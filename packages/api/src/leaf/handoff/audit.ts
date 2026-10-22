import type { AuditLogMethods } from '@librechat/data-schemas';
import { FoundationError } from '../foundation/types';

export interface AdministrativeHandoffReadEvent {
  tenantId: string;
  actorUserId: string;
  handoffId: string;
  groupId: string;
  workOrderId: string;
  senderUserId: string;
  recipientUserId: string;
}

/** A privileged read must not return content without a persisted tenant-scoped audit entry. */
export function createAdministrativeHandoffReadAudit(
  store: Pick<AuditLogMethods, 'recordAuditEntry'>,
): (event: AdministrativeHandoffReadEvent) => Promise<void> {
  return async (event) => {
    if (!event.tenantId.trim() || !event.actorUserId.trim()) {
      throw new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE');
    }
    try {
      const entry = await store.recordAuditEntry(
        {
          action: 'work_handoff.read',
          tenantId: event.tenantId,
          actor: { type: 'user', id: event.actorUserId, name: event.actorUserId },
          target: { type: 'work_handoff', id: event.handoffId },
          metadata: {
            groupId: event.groupId,
            workOrderId: event.workOrderId,
            senderUserId: event.senderUserId,
            recipientUserId: event.recipientUserId,
          },
        },
        { failClosed: true },
      );
      if (
        !entry ||
        entry.action !== 'work_handoff.read' ||
        entry.category !== 'handoff' ||
        entry.tenantId !== event.tenantId ||
        entry.actor.id?.toString() !== event.actorUserId ||
        entry.target.id?.toString() !== event.handoffId ||
        entry.metadata?.groupId !== event.groupId ||
        entry.metadata?.workOrderId !== event.workOrderId ||
        entry.metadata?.senderUserId !== event.senderUserId ||
        entry.metadata?.recipientUserId !== event.recipientUserId ||
        !(entry.createdAt instanceof Date)
      ) {
        throw new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE');
      }
    } catch {
      throw new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE');
    }
  };
}
