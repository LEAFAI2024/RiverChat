import type { AuditLogMethods } from '@librechat/data-schemas';
import { FoundationError } from '../foundation/types';

const objectId = /^[a-f\d]{24}$/;
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;
const positiveId = /^[1-9]\d*$/;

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
    if (
      typeof event.tenantId !== 'string' ||
      !event.tenantId.trim() ||
      !objectId.test(event.actorUserId) ||
      !uuid.test(event.handoffId) ||
      !positiveId.test(event.groupId) ||
      !positiveId.test(event.workOrderId) ||
      !objectId.test(event.senderUserId) ||
      !objectId.test(event.recipientUserId)
    ) {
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
        entry.outcome !== 'success' ||
        entry.tenantId !== event.tenantId ||
        entry.actor.type !== 'user' ||
        entry.actor.id?.toString() !== event.actorUserId ||
        entry.target.type !== 'work_handoff' ||
        entry.target.id?.toString() !== event.handoffId ||
        entry.metadata?.groupId !== event.groupId ||
        entry.metadata?.workOrderId !== event.workOrderId ||
        entry.metadata?.senderUserId !== event.senderUserId ||
        entry.metadata?.recipientUserId !== event.recipientUserId ||
        !(entry.createdAt instanceof Date) ||
        !Number.isFinite(entry.createdAt.getTime())
      ) {
        throw new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE');
      }
    } catch {
      throw new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE');
    }
  };
}
