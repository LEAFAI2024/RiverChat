import type { WorkHandoffServiceDependencies } from './service';
import { workOrderReadPermission } from '../workorders/permissions';
import { WorkHandoffService } from './service';

export function createWorkHandoffRuntimeService(
  dependencies: Omit<WorkHandoffServiceDependencies, 'workOrders' | 'canReceiveWork'>,
  workOrders: WorkHandoffServiceDependencies['workOrders'],
  foundation: {
    verifyUserGroupRead: (
      recipient: { tenantId: string; userId: string },
      groupId: string,
      permission: typeof workOrderReadPermission,
    ) => Promise<boolean>;
  },
): WorkHandoffService {
  return new WorkHandoffService({
    ...dependencies,
    workOrders,
    canReceiveWork: (recipient, groupId) =>
      foundation.verifyUserGroupRead(recipient, groupId, workOrderReadPermission),
  });
}
