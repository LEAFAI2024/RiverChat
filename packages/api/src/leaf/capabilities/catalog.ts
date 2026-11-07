import { FoundationError } from '../foundation/types';

export const workOrderQueryCapabilityId = 'rc.work.work-order.query';
export const reportGenerationCapabilityId = 'rc.work.report.generate';

export interface CapabilityDescriptor {
  id: string;
  revision: number;
  source: string;
}

export type CapabilityResolver = (groupId: string) => Promise<CapabilityDescriptor>;
export type LeafCapabilityHubPort = (
  groupId: string,
  capabilityId?: string,
) => Promise<
  CapabilityDescriptor | { capabilities: Pick<CapabilityDescriptor, 'id' | 'revision'>[] }
>;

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
              error.code === 'WORK_SYSTEM_STORE_UNAVAILABLE')
          ) {
            continue;
          }
          throw error;
        }
      }
      return { capabilities };
    }
    const resolve = resolvers.get(capabilityId);
    if (!resolve) {
      throw new FoundationError('CAPABILITY_HUB_NOT_AVAILABLE');
    }
    return resolve(groupId);
  };
}
