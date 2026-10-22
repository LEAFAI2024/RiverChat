import type { Request } from 'express';
import { SystemCapabilities } from '@librechat/data-schemas';
import type { AuditLogMethods, SystemCapability } from '@librechat/data-schemas';
import type { AuthContext } from '../foundation/types';
import type { ServerRequest } from '../../types/http';
import type { LeafWorkOrderMcpReader } from '../work/work-order-mcp-reader';
import type { WorkHandoffService } from './service';
import { parseWorkOrderDetail } from '../workorders/service';
import { FoundationError } from '../foundation/types';
import {
  createAdministrativeHandoffListAudit,
  createAdministrativeHandoffReadAudit,
} from './audit';

type Controls = Parameters<WorkHandoffService['readAdministrative']>[2];
type ListControls = Parameters<WorkHandoffService['listAdministrative']>[2];

type CapabilityUser = {
  id: string;
  role: string;
  tenantId?: string;
  idOnTheSource?: string | null;
};

/** Recheck the current authenticated principal and grant for every privileged read. */
export async function authorizeAdministrativeHandoff(
  request: Request,
  actor: AuthContext,
  hasCapability: (user: CapabilityUser, capability: SystemCapability) => Promise<boolean>,
): Promise<boolean> {
  const user = (request as ServerRequest).user;
  const id = user?.id ?? user?._id?.toString();
  if (
    !id ||
    id !== actor.riverUserId ||
    user?.tenantId !== actor.tenantId ||
    user?.provider !== 'leaf' ||
    typeof user?.role !== 'string'
  ) {
    return false;
  }
  return hasCapability(
    {
      id,
      role: user.role,
      tenantId: user.tenantId,
      idOnTheSource: user.idOnTheSource,
    },
    SystemCapabilities.ACCESS_ADMIN,
  );
}

/** Binds a current administrator grant to the configured tenant's official exact source read. */
export function createAdministrativeHandoffControls(deps: {
  tenantId: string;
  hasCapability: (user: CapabilityUser, capability: SystemCapability) => Promise<boolean>;
  reader: Pick<LeafWorkOrderMcpReader, 'readExactForSystem'>;
  audit: Pick<AuditLogMethods, 'recordAuditEntry'>;
}): (request: Request) => Controls {
  if (!deps.tenantId.trim()) throw new FoundationError('WORK_HANDOFF_ADMIN_UNAVAILABLE');
  const audit = createAdministrativeHandoffReadAudit(deps.audit);
  return (request) => ({
    authorize: async (actor) => {
      if (actor.tenantId !== deps.tenantId) return false;
      return authorizeAdministrativeHandoff(request, actor, deps.hasCapability);
    },
    readSource: async (_actor, groupId, workOrderId) => {
      const capture = await deps.reader.readExactForSystem(groupId, Number(workOrderId));
      if (
        capture.requestedGroupId !== groupId ||
        capture.requestedWorkOrderId !== workOrderId ||
        String(capture.sourceGroupId) !== groupId ||
        String(capture.sourceWorkOrderId) !== workOrderId ||
        typeof capture.sourcePayload !== 'string'
      ) {
        throw new FoundationError('WORK_HANDOFF_SOURCE_UNAVAILABLE');
      }
      const order = parseWorkOrderDetail(capture.sourcePayload, groupId, Number(workOrderId));
      return {
        tenantId: deps.tenantId,
        detail: {
          groupId,
          order,
          sourceReadAt: capture.sourceReadAt.toISOString(),
          completeness: 'full' as const,
        },
      };
    },
    audit,
  });
}

export function createAdministrativeHandoffListControls(deps: {
  tenantId: string;
  hasCapability: (user: CapabilityUser, capability: SystemCapability) => Promise<boolean>;
  audit: Pick<AuditLogMethods, 'recordAuditEntry'>;
}): (request: Request) => ListControls {
  if (!deps.tenantId.trim()) throw new FoundationError('WORK_HANDOFF_ADMIN_UNAVAILABLE');
  const audit = createAdministrativeHandoffListAudit(deps.audit);
  return (request) => ({
    authorize: async (actor) =>
      actor.tenantId === deps.tenantId &&
      authorizeAdministrativeHandoff(request, actor, deps.hasCapability),
    audit,
  });
}
