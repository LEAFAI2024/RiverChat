import { createOpenIMRecoveryHost } from './openIMRecoveryHost';

it('limits recovery to configured tenant and receiver and resolves the current sender', async () => {
  const getPeer = jest.fn(async (_tenant: string, agentId: string) => ({
    agentId,
    openIMUserId: `im-${agentId}`,
  }));
  let authorize!: (selector: { tenantId: string; recipientAgentId: string }) => Promise<boolean>;
  const host = createOpenIMRecoveryHost({
    tenantId: 'tenant',
    agentIds: ['staff'],
    getPeer,
    inTenantScope: async (_tenant, fn) => fn(),
    createStore: (check) => {
      authorize = check;
      return { listPending: async () => [], complete: async () => true };
    },
  });
  expect(await authorize({ tenantId: 'tenant', recipientAgentId: 'staff' })).toBe(true);
  expect(await authorize({ tenantId: 'other', recipientAgentId: 'staff' })).toBe(false);
  expect(await authorize({ tenantId: 'tenant', recipientAgentId: 'other' })).toBe(false);
  const row = {
    cursor: '1',
    tenantId: 'tenant',
    ownerUserId: 'owner',
    recipientAgentId: 'staff',
    senderAgentId: 'master',
    reservationId: 'reservation',
    clientMsgID: 'client',
  };
  expect(await host.resolveSender(row)).toBe('im-master');
  expect(await host.resolveSender({ ...row, tenantId: 'other' })).toBeNull();
});
