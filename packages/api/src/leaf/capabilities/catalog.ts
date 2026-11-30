import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export const workOrderQueryCapabilityId = 'rc.work.work-order.query';
export const reportGenerationCapabilityId = 'rc.work.report.generate';
export const whatsappMessageSendCapabilityId = 'rc.whatsapp.message.send';
export const calendarListCapabilityId = 'rc.calendar.personal.read';
export const calendarAppointmentCapabilityId = 'rc.calendar.personal.create';
export const calendarUpdateCapabilityId = 'rc.calendar.personal.update';
export const calendarDeleteCapabilityId = 'rc.calendar.personal.delete';
export const todoReminderCreateCapabilityId = 'rc.todo.reminder.create';
export const calendarCapabilityIds: {
  readonly list: typeof calendarListCapabilityId;
  readonly create: typeof calendarAppointmentCapabilityId;
  readonly update: typeof calendarUpdateCapabilityId;
  readonly delete: typeof calendarDeleteCapabilityId;
} = {
  list: calendarListCapabilityId,
  create: calendarAppointmentCapabilityId,
  update: calendarUpdateCapabilityId,
  delete: calendarDeleteCapabilityId,
} as const;
export type CalendarCapabilityAction = keyof typeof calendarCapabilityIds;

export type CapabilityImplementation =
  | {
      sourceKind: 'api';
      method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
      path: string;
    }
  | { sourceKind: 'mcp'; serverName: string; toolName: string }
  | { sourceKind: 'local'; runtime: string; toolName: string };

export type CapabilityAuthorization = {
  feature: string;
  permissions: string[];
};

export interface CapabilityResolutionContext {
  /** Server-owned fresh authorization for the channel's dispatch boundary. */
  authorize?: () => Promise<AuthContext>;
}

export interface CapabilityDescriptor {
  id: string;
  revision: number;
  source: string;
  /** Human and agent-facing action summary; source modules retain execution ownership. */
  description?: string;
  /** Model-callable tool name when this capability has a request-bound tool entry. */
  tool?: string;
  /** Exact accepted input schema for the capability action. */
  parameters?: Record<string, unknown>;
  /** Source operation mappings for the same canonical capability. */
  implementations?: CapabilityImplementation[];
  /** Access requirement that discovery and execution must re-evaluate. */
  authorization?: CapabilityAuthorization;
}

/** A request-scoped capability that owns both discovery and execution. */
export interface RequestCapabilityRegistration {
  readonly id: string;
  readonly revision: number;
  readonly source: string;
  readonly authorization: {
    readonly feature: string;
    readonly permissions: readonly string[];
  };
  readonly schema: {
    readonly jsonSchema: Record<string, unknown>;
    parse(value: unknown): unknown;
  };
  resolve(context: {
    readonly groupId: string;
    readonly authorization?: CapabilityResolutionContext;
  }): Promise<
    Omit<CapabilityDescriptor, 'id' | 'revision' | 'source' | 'parameters' | 'authorization'>
  >;
  /** Recheck current identity, Group, feature and resource access before any side effect. */
  invoke(context: { readonly groupId: string }, input: unknown): Promise<unknown>;
}

export type CapabilityInvokePort = (
  groupId: string,
  capabilityId: string,
  revision: number,
  input: unknown,
  context?: CapabilityResolutionContext,
) => Promise<unknown>;

export type CapabilityResolver = (
  groupId: string,
  context?: CapabilityResolutionContext,
) => Promise<CapabilityDescriptor>;
export type LeafCapabilityHubPort = (
  groupId: string,
  capabilityId?: string,
  context?: CapabilityResolutionContext,
) => Promise<
  CapabilityDescriptor | { capabilities: Pick<CapabilityDescriptor, 'id' | 'revision'>[] }
>;

/** Resolve against the live request-owned registry; the resolver performs its own authorization. */
export async function resolveRegisteredCapability(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  groupId: string,
  capabilityId: string,
  context?: CapabilityResolutionContext,
): Promise<CapabilityDescriptor> {
  const resolve = resolvers.get(capabilityId);
  if (!resolve) throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  const descriptor = await resolve(groupId, context);
  if (descriptor.id !== capabilityId || resolvers.get(capabilityId) !== resolve) {
    throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  }
  return descriptor;
}

export function createCapabilityHub(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  validateGroup: (groupId: string) => void,
): LeafCapabilityHubPort {
  return async (groupId, capabilityId = workOrderQueryCapabilityId, context) => {
    validateGroup(groupId);
    if (capabilityId === 'list') {
      const capabilities: Pick<CapabilityDescriptor, 'id' | 'revision'>[] = [];
      // Scope creation acquires the same per-user lock for these checks.
      for (const [registeredId] of resolvers) {
        try {
          const { id, revision } = await resolveRegisteredCapability(
            resolvers,
            groupId,
            registeredId,
            context,
          );
          capabilities.push({ id, revision });
        } catch (error) {
          if (
            error instanceof FoundationError &&
            (error.code === 'PERMISSION_DENIED' ||
              error.code === 'LEAF_FEATURE_DENIED' ||
              error.code === 'WORK_SYSTEM_STORE_UNAVAILABLE' ||
              error.code === 'WHATSAPP_ACTION_FORBIDDEN' ||
              error.code === 'WHATSAPP_ACTION_CONFIGURATION_REQUIRED' ||
              error.code === 'WHATSAPP_COMPANY_LINES_DISABLED' ||
              error.code === 'GROUP_NOT_AUTHORIZED' ||
              error.code === 'CONVERSATION_SCOPE_NOT_USABLE')
          ) {
            continue;
          }
          throw error;
        }
      }
      return { capabilities };
    }
    return resolveRegisteredCapability(resolvers, groupId, capabilityId, context);
  };
}
