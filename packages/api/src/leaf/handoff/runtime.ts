import type { WorkHandoffServiceDependencies } from './service';
import { workOrderReadPermission } from '../workorders/permissions';
import { FoundationError } from '../foundation/types';
import { WorkHandoffService } from './service';

export type WorkHandoffRuntimeDependencies = Omit<
  WorkHandoffServiceDependencies,
  'workOrders' | 'canReceiveWork' | 'leaseMs'
> & {
  loadConfig: (options: { baseOnly: true }) => Promise<{
    config?: { leafHandoff?: { enabled: boolean; claimLeaseMs?: number } };
  }>;
};

export function createWorkHandoffRuntimeService(
  dependencies: Omit<WorkHandoffServiceDependencies, 'workOrders' | 'canReceiveWork'>,
  workOrders: WorkHandoffServiceDependencies['workOrders'],
  foundation: {
    verifyUserGroupRead: (
      recipient: { tenantId: string; userId: string },
      groupId: string,
      permission: typeof workOrderReadPermission,
    ) => Promise<boolean>;
    recipientBindings?: (
      tenantId: string,
      groupId: string,
      leafUserIds: string[],
    ) => Promise<Array<{ leafUserId: string; riverUserId: string }>>;
  },
): WorkHandoffService {
  return new WorkHandoffService({
    ...dependencies,
    workOrders,
    canReceiveWork: (recipient, groupId) =>
      foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
    recipientBindings: foundation.recipientBindings?.bind(foundation),
  });
}

export function createWorkHandoffServiceResolver(
  dependencies: WorkHandoffRuntimeDependencies,
  workOrders: WorkHandoffServiceDependencies['workOrders'],
  foundation: Parameters<typeof createWorkHandoffRuntimeService>[2],
): () => Promise<WorkHandoffService> {
  const { loadConfig, ...serviceDependencies } = dependencies;
  let current: { leaseMs: number; service: WorkHandoffService } | undefined;
  return async () => {
    const config = await loadConfig({ baseOnly: true });
    const handoff = config.config?.leafHandoff;
    if (handoff?.enabled !== true) throw new FoundationError('WORK_HANDOFF_DISABLED');
    const leaseMs = handoff.claimLeaseMs ?? 60_000;
    if (current?.leaseMs === leaseMs) return current.service;
    const service = createWorkHandoffRuntimeService(
      { ...serviceDependencies, leaseMs },
      workOrders,
      foundation,
    );
    current = { leaseMs, service };
    return service;
  };
}
