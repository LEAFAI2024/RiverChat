import { z } from 'zod';
import { createHash } from 'crypto';
import { tool } from '@librechat/agents/langchain/tools';
import { calendarInputSchema, PermissionTypes, Permissions } from 'librechat-data-provider';
import type { StructuredToolInterface } from '@librechat/agents/langchain/tools';
import type { CalendarMethods, CalendarRecord } from '@librechat/data-schemas';
import type { CalendarInput } from 'librechat-data-provider';
import type {
  CapabilityDescriptor,
  CapabilityImplementation,
  CapabilityResolver,
} from '../capabilities/catalog';
import type { LeafFeatureAction, LeafFeatureAuthorizer } from '../features/permissions';
import { FoundationError } from '../foundation/types';

const calendarSource = 'riverchat_personal_calendar';
export const calendarListCapabilityId = 'rc.calendar.personal.read';
export const calendarAppointmentCapabilityId = 'rc.calendar.personal.create';
export const calendarUpdateCapabilityId = 'rc.calendar.personal.update';
export const calendarDeleteCapabilityId = 'rc.calendar.personal.delete';

const calendarRangeSchema = z
  .object({
    from: z.string().datetime({ offset: true }),
    to: z.string().datetime({ offset: true }),
    cursorStart: z.string().datetime({ offset: true }).optional(),
    cursorId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (value) =>
      Date.parse(value.from) < Date.parse(value.to) &&
      Date.parse(value.to) - Date.parse(value.from) <= 366 * 86400000 &&
      (value.cursorStart === undefined) === (value.cursorId === undefined),
  );
const updateInputSchema = z
  .object({
    eventId: z.string().uuid(),
    revision: z.number().int().nonnegative(),
    event: calendarInputSchema,
  })
  .strict();
const deleteInputSchema = z
  .object({ eventId: z.string().uuid(), revision: z.number().int().nonnegative() })
  .strict();

type CalendarRangeInput = z.infer<typeof calendarRangeSchema>;
type CalendarListResult = Awaited<ReturnType<CalendarMethods['listCalendarEvents']>>;
type CalendarAppointmentPort = (input: CalendarInput, requestId: string) => Promise<CalendarRecord>;
type CalendarListPort = (input: CalendarRangeInput) => Promise<CalendarListResult>;
type CalendarUpdatePort = (
  eventId: string,
  revision: number,
  input: CalendarInput,
) => Promise<CalendarRecord>;
type CalendarDeletePort = (eventId: string, revision: number) => Promise<{ deleted: true }>;
export type CalendarAction = 'list' | 'create' | 'update' | 'delete';
export type CalendarAssistantToolsOptions = {
  actions: readonly CalendarAction[];
  methods: CalendarMethods;
  scope: { userId: string; tenantId?: string };
  authorize: LeafFeatureAuthorizer;
  authorizeCapability: (capabilityId: string) => Promise<void>;
  runStorage: <T>(fn: () => Promise<T>) => Promise<T>;
};

const toolMetadata: Record<
  CalendarAction,
  Pick<CapabilityDescriptor, 'tool' | 'description' | 'parameters'>
> = {
  list: {
    tool: { name: 'leaf_calendar_list_appointments' },
    description:
      'List the authenticated user’s personal RiverChat Calendar events in a bounded ISO date range. Continue using nextCursor when returned; results are pages of at most 500 events.',
    parameters: {
      type: 'object',
      properties: {
        from: { type: 'string', format: 'date-time' },
        to: { type: 'string', format: 'date-time' },
        cursorStart: { type: 'string', format: 'date-time' },
        cursorId: { type: 'string', format: 'uuid' },
      },
      required: ['from', 'to'],
      additionalProperties: false,
    },
  },
  create: {
    tool: { name: 'leaf_calendar_set_appointment' },
    description:
      'Create a personal RiverChat Calendar appointment. Requires explicit start, end, timezone and title; never invent a date or time.',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 256 },
        start: { type: 'string', format: 'date-time' },
        end: { type: 'string', format: 'date-time' },
        timezone: { type: 'string', maxLength: 128 },
        allDay: { type: 'boolean' },
      },
      required: ['title', 'start', 'end', 'timezone', 'allDay'],
      additionalProperties: false,
    },
  },
  update: {
    tool: { name: 'leaf_calendar_update_appointment' },
    description:
      'Update a personal RiverChat Calendar appointment using the exact event ID and revision from a recent read.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', format: 'uuid' },
        revision: { type: 'integer', minimum: 0 },
        event: {
          type: 'object',
          properties: {
            title: { type: 'string', minLength: 1, maxLength: 256 },
            start: { type: 'string', format: 'date-time' },
            end: { type: 'string', format: 'date-time' },
            timezone: { type: 'string', minLength: 1, maxLength: 128 },
            allDay: { type: 'boolean' },
          },
          required: ['title', 'start', 'end', 'timezone', 'allDay'],
          additionalProperties: false,
        },
      },
      required: ['eventId', 'revision', 'event'],
      additionalProperties: false,
    },
  },
  delete: {
    tool: { name: 'leaf_calendar_delete_appointment' },
    description:
      'Delete a personal RiverChat Calendar appointment using the exact event ID and revision from a recent read.',
    parameters: {
      type: 'object',
      properties: {
        eventId: { type: 'string', format: 'uuid' },
        revision: { type: 'integer', minimum: 0 },
      },
      required: ['eventId', 'revision'],
      additionalProperties: false,
    },
  },
};

const calendarCapabilityIds: Record<CalendarAction, string> = {
  list: calendarListCapabilityId,
  create: calendarAppointmentCapabilityId,
  update: calendarUpdateCapabilityId,
  delete: calendarDeleteCapabilityId,
};

const calendarPermissions: Record<CalendarAction, LeafFeatureAction> = {
  list: 'READ',
  create: 'CREATE',
  update: 'UPDATE',
  delete: 'DELETE',
};

const httpImplementation: Record<
  CalendarAction,
  Extract<CapabilityImplementation, { sourceKind: 'api' }>
> = {
  list: { sourceKind: 'api', method: 'GET', path: '/api/calendar' },
  create: { sourceKind: 'api', method: 'POST', path: '/api/calendar' },
  update: { sourceKind: 'api', method: 'PATCH', path: '/api/calendar/:id' },
  delete: { sourceKind: 'api', method: 'DELETE', path: '/api/calendar/:id' },
};

export function createCalendarCapabilityResolvers(
  getWorkSessionId: (groupId: string) => unknown,
  authorize: LeafFeatureAuthorizer,
): Record<CalendarAction, CapabilityResolver> {
  const create = (action: CalendarAction): CapabilityResolver => async (groupId) => {
    getWorkSessionId(groupId);
    const permission = calendarPermissions[action];
    await authorize(PermissionTypes.LEAF_CALENDAR, permission);
    const metadata = toolMetadata[action];
    const descriptor: CapabilityDescriptor = {
      id: calendarCapabilityIds[action],
      revision: 1,
      source: calendarSource,
      ...metadata,
      authorization: {
        feature: PermissionTypes.LEAF_CALENDAR,
        permissions: [Permissions.USE, permission],
      },
      implementations: [
        httpImplementation[action],
        { sourceKind: 'local', runtime: 'riverchat_agent', toolName: metadata.tool.name },
      ],
    };
    return descriptor;
  };
  return {
    list: create('list'),
    create: create('create'),
    update: create('update'),
    delete: create('delete'),
  };
}

function requestIdFromToolCall(toolCallId: string | undefined): string | undefined {
  if (!toolCallId) return undefined;
  const bytes = createHash('sha256').update(toolCallId).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function safeToolFailure(error: unknown, fallback: string): string {
  return JSON.stringify({
    success: false,
    code: error instanceof FoundationError ? error.code : fallback,
  });
}

export function createCalendarListTool(invoke: CalendarListPort): StructuredToolInterface {
  return tool(
    async (input) => {
      try {
        const range = calendarRangeSchema.parse(input);
        const result = await invoke(range);
        return JSON.stringify({ success: true, data: result });
      } catch (error) {
        return safeToolFailure(error, 'CALENDAR_LIST_FAILED');
      }
    },
    {
      name: 'leaf_calendar_list_appointments',
      description:
        'List events in the authenticated RiverChat user’s personal Calendar for an explicit ISO time range of at most 366 days. Read-only. Results are paginated at 500 events; if nextCursor is returned, continue with the same range and both cursorStart and cursorId. Never claim a page is complete when nextCursor exists. This is not a LEAF Task or Work Order list.',
      schema: calendarRangeSchema,
    },
  );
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
        return safeToolFailure(error, 'CALENDAR_APPOINTMENT_FAILED');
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

export function createCalendarAppointmentUpdateTool(
  invoke: CalendarUpdatePort,
): StructuredToolInterface {
  return tool(
    async (input) => {
      try {
        const parsed = updateInputSchema.parse(input);
        const result = await invoke(parsed.eventId, parsed.revision, parsed.event);
        return JSON.stringify({ success: true, data: result });
      } catch (error) {
        return safeToolFailure(error, 'CALENDAR_UPDATE_FAILED');
      }
    },
    {
      name: 'leaf_calendar_update_appointment',
      description:
        'Update an existing appointment in the authenticated RiverChat user’s personal Calendar. Use the exact event ID and revision returned by a recent Calendar read; the revision is required to prevent overwriting a newer change. Do not invent IDs or revisions.',
      schema: updateInputSchema,
    },
  );
}

export function createCalendarAppointmentDeleteTool(
  invoke: CalendarDeletePort,
): StructuredToolInterface {
  return tool(
    async (input) => {
      try {
        const parsed = deleteInputSchema.parse(input);
        const result = await invoke(parsed.eventId, parsed.revision);
        return JSON.stringify({ success: true, data: result });
      } catch (error) {
        return safeToolFailure(error, 'CALENDAR_DELETE_FAILED');
      }
    },
    {
      name: 'leaf_calendar_delete_appointment',
      description:
        'Delete an appointment from the authenticated RiverChat user’s personal Calendar. Use the exact event ID and revision returned by a recent Calendar read; the revision is required to prevent deleting a newer change. Do not invent IDs or revisions.',
      schema: deleteInputSchema,
    },
  );
}

export function createCalendarAppointmentCapabilityResolver(
  getWorkSessionId: (groupId: string) => unknown,
  authorize: LeafFeatureAuthorizer,
): CapabilityResolver {
  return createCalendarCapabilityResolvers(getWorkSessionId, authorize).create;
}

export function createCalendarAssistantTools({
  methods,
  scope,
  authorize,
  authorizeCapability,
  runStorage,
  actions,
}: CalendarAssistantToolsOptions): Partial<Record<CalendarAction, StructuredToolInterface>> {
  const authorizeAction = (action: CalendarAction) => () =>
    authorizeCapability(calendarCapabilityIds[action]);
  const tools: Partial<Record<CalendarAction, StructuredToolInterface>> = {};
  if (actions.includes('list')) {
    tools.list = createCalendarListTool(
      createCalendarListPort(methods, scope, authorize, runStorage, authorizeAction('list')),
    );
  }
  if (actions.includes('create')) {
    tools.create = createCalendarAppointmentTool(
      createCalendarAppointmentPort(methods, scope, authorize, runStorage, authorizeAction('create')),
    );
  }
  if (actions.includes('update')) {
    tools.update = createCalendarAppointmentUpdateTool(
      createCalendarAppointmentUpdatePort(
        methods,
        scope,
        authorize,
        runStorage,
        authorizeAction('update'),
      ),
    );
  }
  if (actions.includes('delete')) {
    tools.delete = createCalendarAppointmentDeleteTool(
      createCalendarAppointmentDeletePort(
        methods,
        scope,
        authorize,
        runStorage,
        authorizeAction('delete'),
      ),
    );
  }
  return tools;
}

function eventFields(input: CalendarInput) {
  return {
    title: input.title,
    start: new Date(input.start),
    end: new Date(input.end),
    timezone: input.timezone,
    allDay: input.allDay,
  };
}

export function createCalendarListPort(
  methods: Pick<CalendarMethods, 'listCalendarEvents'>,
  scope: { userId: string; tenantId?: string },
  authorize: LeafFeatureAuthorizer,
  runStorage: <T>(fn: () => Promise<T>) => Promise<T>,
  authorizeCapability: () => Promise<void>,
): CalendarListPort {
  return async (input) => {
    await authorizeCapability();
    await authorize(PermissionTypes.LEAF_CALENDAR, Permissions.READ);
    const cursor =
      input.cursorStart && input.cursorId
        ? { start: new Date(input.cursorStart), id: input.cursorId }
        : undefined;
    return runStorage(() =>
      methods.listCalendarEvents(scope, new Date(input.from), new Date(input.to), cursor),
    );
  };
}

export function createCalendarAppointmentPort(
  methods: Pick<CalendarMethods, 'createCalendarEvent'>,
  scope: { userId: string; tenantId?: string },
  authorize: LeafFeatureAuthorizer,
  runStorage: <T>(fn: () => Promise<T>) => Promise<T>,
  authorizeCapability: () => Promise<void>,
): CalendarAppointmentPort {
  return async (input, requestId) => {
    await authorizeCapability();
    await authorize(PermissionTypes.LEAF_CALENDAR, Permissions.CREATE);
    const result = await runStorage(() =>
      methods.createCalendarEvent(scope, requestId, eventFields(input)),
    );
    if (result.status === 'conflict') throw new FoundationError('CALENDAR_REQUEST_CONFLICT');
    return result.record;
  };
}

export function createCalendarAppointmentUpdatePort(
  methods: Pick<CalendarMethods, 'updateCalendarEvent'>,
  scope: { userId: string; tenantId?: string },
  authorize: LeafFeatureAuthorizer,
  runStorage: <T>(fn: () => Promise<T>) => Promise<T>,
  authorizeCapability: () => Promise<void>,
): CalendarUpdatePort {
  return async (eventId, revision, input) => {
    await authorizeCapability();
    await authorize(PermissionTypes.LEAF_CALENDAR, Permissions.UPDATE);
    const result = await runStorage(() =>
      methods.updateCalendarEvent(scope, eventId, revision, eventFields(input)),
    );
    if (result.status !== 'updated') {
      throw new FoundationError(
        result.status === 'not_found' ? 'CALENDAR_EVENT_NOT_FOUND' : 'CALENDAR_EVENT_CONFLICT',
      );
    }
    return result.record;
  };
}

export function createCalendarAppointmentDeletePort(
  methods: Pick<CalendarMethods, 'removeCalendarEvent'>,
  scope: { userId: string; tenantId?: string },
  authorize: LeafFeatureAuthorizer,
  runStorage: <T>(fn: () => Promise<T>) => Promise<T>,
  authorizeCapability: () => Promise<void>,
): CalendarDeletePort {
  return async (eventId, revision) => {
    await authorizeCapability();
    await authorize(PermissionTypes.LEAF_CALENDAR, Permissions.DELETE);
    const result = await runStorage(() => methods.removeCalendarEvent(scope, eventId, revision));
    if (result.status === 'not_found') throw new FoundationError('CALENDAR_EVENT_NOT_FOUND');
    if (result.status === 'conflict') throw new FoundationError('CALENDAR_EVENT_CONFLICT');
    return { deleted: true };
  };
}
