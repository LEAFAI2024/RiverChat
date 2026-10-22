import type { AuditLogMethods } from '@librechat/data-schemas';
import { createAdministrativeHandoffReadAudit } from './audit';

const event = {
  tenantId: 'team-one',
  actorUserId: '507f1f77bcf86cd799439099',
  handoffId: '36fe7a43-d8ad-4ed6-a1a4-85be945a6d39',
  groupId: '764',
  workOrderId: '1164',
  senderUserId: '507f1f77bcf86cd799439011',
  recipientUserId: '507f191e810c19729de860ea',
};

function fixture() {
  const recordAuditEntry = jest.fn<
    ReturnType<AuditLogMethods['recordAuditEntry']>,
    Parameters<AuditLogMethods['recordAuditEntry']>
  >();
  const audit = createAdministrativeHandoffReadAudit({ recordAuditEntry });
  return { audit, recordAuditEntry };
}

it('writes a tenant-scoped audit event before acknowledging a privileged read', async () => {
  const { audit, recordAuditEntry } = fixture();
  recordAuditEntry.mockResolvedValue({
    action: 'work_handoff.read',
    category: 'handoff',
    tenantId: event.tenantId,
    actor: { id: event.actorUserId },
    target: { id: event.handoffId },
    metadata: {
      groupId: event.groupId,
      workOrderId: event.workOrderId,
      senderUserId: event.senderUserId,
      recipientUserId: event.recipientUserId,
    },
    createdAt: new Date(),
  } as Awaited<ReturnType<AuditLogMethods['recordAuditEntry']>>);

  await expect(audit(event)).resolves.toBeUndefined();
  expect(recordAuditEntry).toHaveBeenCalledWith(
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
  expect(JSON.stringify(recordAuditEntry.mock.calls)).not.toContain('instruction');
});

it('rejects missing, failed, or mismatched audit writes without exposing raw writer errors', async () => {
  const { audit, recordAuditEntry } = fixture();
  await expect(audit(event)).rejects.toThrow('WORK_HANDOFF_AUDIT_UNAVAILABLE');
  recordAuditEntry.mockResolvedValueOnce(null);
  await expect(audit(event)).rejects.toThrow('WORK_HANDOFF_AUDIT_UNAVAILABLE');
  recordAuditEntry.mockRejectedValueOnce(new Error('secret database connection string'));
  await expect(audit(event)).rejects.toThrow('WORK_HANDOFF_AUDIT_UNAVAILABLE');
  recordAuditEntry.mockResolvedValueOnce({
    action: 'work_handoff.read',
    category: 'handoff',
    tenantId: 'team-two',
    actor: { id: event.actorUserId },
    target: { id: event.handoffId },
    metadata: {
      groupId: event.groupId,
      workOrderId: event.workOrderId,
      senderUserId: event.senderUserId,
      recipientUserId: event.recipientUserId,
    },
    createdAt: new Date(),
  } as Awaited<ReturnType<AuditLogMethods['recordAuditEntry']>>);
  await expect(audit(event)).rejects.toThrow('WORK_HANDOFF_AUDIT_UNAVAILABLE');
  expect(recordAuditEntry).toHaveBeenCalledTimes(4);
});

it('never routes a blank tenant to the platform audit chain', async () => {
  const { audit, recordAuditEntry } = fixture();
  await expect(audit({ ...event, tenantId: ' ' })).rejects.toThrow(
    'WORK_HANDOFF_AUDIT_UNAVAILABLE',
  );
  expect(recordAuditEntry).not.toHaveBeenCalled();
});
