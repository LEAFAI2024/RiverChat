import { workOrderReadPermission } from '../workorders/permissions';
import { createWorkHandoffRuntimeService } from './runtime';

describe('runtime handoff authorization', () => {
  it.each([
    ['denied', false],
    ['unavailable', new Error('synthetic foundation outage')],
  ])(
    'stops on a %s recipient Group check before reading the Work Order',
    async (_case, decision) => {
      const store = {
        createWorkHandoff: jest.fn(),
        getReceivedWorkHandoff: jest.fn(),
        getSentWorkHandoff: jest.fn(),
        claimWorkHandoff: jest.fn(),
        cancelWorkHandoff: jest.fn(),
        updateWorkHandoff: jest.fn(),
      };
      const workOrders = { get: jest.fn() };
      const foundation = {
        verifyUserGroupRead: jest.fn(async () => {
          if (decision instanceof Error) throw decision;
          return decision;
        }),
      };
      const service = createWorkHandoffRuntimeService(
        {
          store,
          drafts: { saveWorkHandoffDraft: jest.fn(), verifyWorkHandoffDraft: jest.fn() },
          findRecipient: async () => ({ tenantId: 'tenant-1', provider: 'leaf' }),
          canUseAgent: async () => true,
          leaseMs: 60_000,
        },
        workOrders,
        foundation,
      );

      const create = service.create(
        {
          tenantId: 'tenant-1',
          riverUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
          leafUserId: '61',
          sessionId: 'a'.repeat(64),
        },
        {
          id: '00000000-0000-4000-8000-000000000001',
          recipientUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          senderAgentId: 'sender-agent',
          recipientAgentId: 'recipient-agent',
          groupId: '772',
          workOrderId: '1164',
          instruction: 'Prepare a draft only.',
        },
      );
      if (decision instanceof Error) {
        await expect(create).rejects.toBe(decision);
      } else {
        await expect(create).rejects.toMatchObject({
          code: 'WORK_HANDOFF_RECIPIENT_NOT_AUTHORIZED',
        });
      }
      expect(foundation.verifyUserGroupRead).toHaveBeenCalledWith(
        { tenantId: 'tenant-1', userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' },
        '772',
        workOrderReadPermission,
      );
      expect(workOrders.get).not.toHaveBeenCalled();
      expect(store.createWorkHandoff).not.toHaveBeenCalled();
    },
  );
});
