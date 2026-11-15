import type { AuditLogMethods } from '@librechat/data-schemas';
import { FoundationError } from '../foundation/types';

type AuditReceipt = Pick<
  NonNullable<Awaited<ReturnType<AuditLogMethods['recordAuditEntry']>>>,
  'action' | 'category' | 'outcome' | 'tenantId' | 'actor' | 'target' | 'metadata' | 'createdAt'
>;
export interface HandoffAuditStore {
  recordAuditEntry: (
    ...args: Parameters<AuditLogMethods['recordAuditEntry']>
  ) => Promise<AuditReceipt | null>;
}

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
  store: HandoffAuditStore,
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

/** Every successful collection query, including an empty page, must leave a durable audit row. */
export function createAdministrativeHandoffListAudit(
  store: HandoffAuditStore,
): (event: {
  tenantId: string;
  actorUserId: string;
  groupId?: string;
  resultCount: number;
  handoffIds: string[];
}) => Promise<void> {
  return async (event) => {
    if (
      typeof event.tenantId !== 'string' ||
      !event.tenantId.trim() ||
      !objectId.test(event.actorUserId) ||
      (event.groupId !== undefined && !positiveId.test(event.groupId)) ||
      !Number.isSafeInteger(event.resultCount) ||
      event.resultCount < 0 ||
      event.resultCount > 50 ||
      !Array.isArray(event.handoffIds) ||
      event.handoffIds.length !== event.resultCount ||
      event.handoffIds.some((id) => typeof id !== 'string' || !uuid.test(id))
    ) {
      throw new FoundationError('WORK_HANDOFF_AUDIT_UNAVAILABLE');
    }
    try {
      const metadata = {
        ...(event.groupId ? { groupId: event.groupId } : {}),
        resultCount: event.resultCount,
        handoffIds: event.handoffIds.join(','),
      };
      const entry = await store.recordAuditEntry(
        {
          action: 'work_handoff.list',
          tenantId: event.tenantId,
          actor: { type: 'user', id: event.actorUserId, name: event.actorUserId },
          target: { type: 'work_handoff', name: 'collection' },
          metadata,
        },
        { failClosed: true },
      );
      if (
        !entry ||
        entry.action !== 'work_handoff.list' ||
        entry.category !== 'handoff' ||
        entry.outcome !== 'success' ||
        entry.tenantId !== event.tenantId ||
        entry.actor.type !== 'user' ||
        entry.actor.id?.toString() !== event.actorUserId ||
        entry.target.type !== 'work_handoff' ||
        entry.target.name !== 'collection' ||
        entry.metadata?.groupId !== event.groupId ||
        entry.metadata?.resultCount !== event.resultCount ||
        entry.metadata?.handoffIds !== metadata.handoffIds ||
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
