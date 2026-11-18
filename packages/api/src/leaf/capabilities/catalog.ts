import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export const workOrderQueryCapabilityId = 'rc.work.work-order.query';
export const reportGenerationCapabilityId = 'rc.work.report.generate';
export const whatsappMessageSendCapabilityId = 'rc.whatsapp.message.send';
export const calendarAppointmentCapabilityId = 'rc.calendar.personal.create';

export interface CapabilityResolutionContext {
  /** Server-owned fresh authorization for the channel's dispatch boundary. */
  authorize?: () => Promise<AuthContext>;
}

export interface CapabilityDescriptor {
  id: string;
  revision: number;
  source: string;
}

export type CapabilityResolver = (
  groupId: string,
  context?: CapabilityResolutionContext,
) => Promise<CapabilityDescriptor>;
export type LeafCapabilityHubPort = (
  groupId: string,
  capabilityId?: string,
) => Promise<
  CapabilityDescriptor | { capabilities: Pick<CapabilityDescriptor, 'id' | 'revision'>[] }
>;

/** Resolve against the live request-owned registry; the resolver performs its own authorization. */
export function resolveRegisteredCapability(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  groupId: string,
  capabilityId: string,
  context?: CapabilityResolutionContext,
): Promise<CapabilityDescriptor> {
  const resolve = resolvers.get(capabilityId);
  if (!resolve) throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  return resolve(groupId, context);
}

export function createCapabilityHub(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  validateGroup: (groupId: string) => void,
): LeafCapabilityHubPort {
  return async (groupId, capabilityId = workOrderQueryCapabilityId) => {
    if (capabilityId === 'list') {
      validateGroup(groupId);
      const capabilities: Pick<CapabilityDescriptor, 'id' | 'revision'>[] = [];
      // Scope creation acquires the same per-user lock for these checks.
      for (const resolve of resolvers.values()) {
        try {
          const { id, revision } = await resolve(groupId);
          capabilities.push({ id, revision });
        } catch (error) {
          if (
            error instanceof FoundationError &&
            (error.code === 'PERMISSION_DENIED' ||
              error.code === 'LEAF_FEATURE_DENIED' ||
              error.code === 'WORK_SYSTEM_STORE_UNAVAILABLE' ||
              error.code === 'WHATSAPP_ACTION_FORBIDDEN' ||
              error.code === 'WHATSAPP_ACTION_CONFIGURATION_REQUIRED' ||
              error.code === 'WHATSAPP_COMPANY_LINES_DISABLED')
          ) {
            continue;
          }
          throw error;
        }
      }
      return { capabilities };
    }
    return resolveRegisteredCapability(resolvers, groupId, capabilityId);
  };
}
