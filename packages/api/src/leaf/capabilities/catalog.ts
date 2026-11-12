import type { AuthContext } from '../foundation/types';
import { FoundationError } from '../foundation/types';

export const workOrderQueryCapabilityId = 'rc.work.work-order.query';
export const reportGenerationCapabilityId = 'rc.work.report.generate';
export const whatsappMessageSendCapabilityId = 'rc.whatsapp.message.send';

export interface CapabilityDescriptor {
  id: string;
  revision: number;
  source: string;
}

export interface CapabilityResolutionContext {
  /** The host supplies fresh authorization at the channel dispatch boundary. */
  authorize?: () => Promise<AuthContext>;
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

/** Resolve the registered capability; callers must authorize again at dispatch. */
export async function resolveRegisteredCapability(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  groupId: string,
  capabilityId: string,
  context?: CapabilityResolutionContext,
): Promise<CapabilityDescriptor> {
  const resolve = resolvers.get(capabilityId);
  if (!resolve) throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  const descriptor = await resolve(groupId, context);
  if (
    !descriptor ||
    descriptor.id !== capabilityId ||
    !Number.isSafeInteger(descriptor.revision) ||
    descriptor.revision < 1 ||
    typeof descriptor.source !== 'string' ||
    !descriptor.source.trim() ||
    descriptor.source !== descriptor.source.trim() ||
    resolvers.get(capabilityId) !== resolve
  )
    throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
  return descriptor;
}

export function createCapabilityHub(
  resolvers: ReadonlyMap<string, CapabilityResolver>,
  validateGroup: (groupId: string) => void,
): LeafCapabilityHubPort {
  return async (groupId, capabilityId = workOrderQueryCapabilityId) => {
    validateGroup(groupId);
    if (capabilityId === 'list') {
      const capabilities: Pick<CapabilityDescriptor, 'id' | 'revision'>[] = [];
      // Scope creation acquires the same per-user lock for these checks.
      for (const registeredId of resolvers.keys()) {
        try {
          const { id, revision } = await resolveRegisteredCapability(
            resolvers,
            groupId,
            registeredId,
          );
          capabilities.push({ id, revision });
        } catch (error) {
          if (
            error instanceof FoundationError &&
            (error.code === 'PERMISSION_DENIED' ||
              error.code === 'LEAF_FEATURE_DENIED' ||
              error.code === 'WORK_SYSTEM_STORE_UNAVAILABLE')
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
