import { createWorkHandoffRuntimeService, createWorkHandoffServiceResolver } from './runtime';
import { workOrderReadPermission } from '../workorders/permissions';

describe('runtime handoff authorization', () => {
  it('reads an authorized Work Order and saves the handoff after the recipient Group check', async () => {
    const sender = {
      tenantId: 'tenant-1',
      riverUserId: 'aaaaaaaaaaaaaaaaaaaaaaaa',
      leafUserId: '61',
      sessionId: 'a'.repeat(64),
    };
    const input = {
      id: '00000000-0000-4000-8000-000000000001',
      recipientUserId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
      senderAgentId: 'sender-agent',
      recipientAgentId: 'recipient-agent',
      groupId: '772',
      workOrderId: '1164',
      instruction: 'Prepare a draft only.',
    };
    const saved = { id: input.id, status: 'pending' };
    const store = {
      createWorkHandoff: jest.fn().mockResolvedValue(saved),
      getReceivedWorkHandoff: jest.fn(),
      listReceivedWorkHandoffs: jest.fn(),
      listSentWorkHandoffs: jest.fn(),
      listAdministrativeWorkHandoffs: jest.fn(),
      getSentWorkHandoff: jest.fn(),
      getScopedWorkHandoff: jest.fn(),
      claimWorkHandoff: jest.fn(),
      cancelWorkHandoff: jest.fn(),
      pauseWorkHandoff: jest.fn(),
      resumeWorkHandoff: jest.fn(),
      revisePendingWorkHandoff: jest.fn(),
      reassignPendingWorkHandoff: jest.fn(),
      updateWorkHandoff: jest.fn(),
    };
    const workOrders = {
      get: jest.fn(async () => ({
        groupId: '772',
        sourceReadAt: '2026-10-22T00:00:00.000Z',
        completeness: 'full' as const,
        order: {
          id: 1164,
          groupId: '772',
          title: 'Inspection',
          status: 'pending',
          priority: 'medium',
          createdBy: 'system',
        },
      })),
    };
    const foundation = { verifyUserGroupRead: jest.fn(async () => true) };
    const service = createWorkHandoffRuntimeService(
      {
        store,
        drafts: {
          saveWorkHandoffDraft: jest.fn(),
          verifyWorkHandoffDraft: jest.fn(),
          getSentWorkHandoffResult: jest.fn(),
        },
        findRecipient: async () => ({ tenantId: 'tenant-1', provider: 'leaf' }),
        canUseAgent: async () => true,
        leaseMs: 60_000,
      },
      workOrders,
      foundation,
    );

    await expect(service.create(sender, input)).resolves.toBe(saved);
    expect(foundation.verifyUserGroupRead).toHaveBeenCalledWith(
      { tenantId: 'tenant-1', userId: input.recipientUserId },
      input.groupId,
      workOrderReadPermission,
    );
    expect(workOrders.get).toHaveBeenCalledWith(sender, input.groupId, input.workOrderId);
    expect(store.createWorkHandoff).toHaveBeenCalledWith({
      sender: { tenantId: sender.tenantId, userId: sender.riverUserId },
      input: expect.objectContaining({
        ...input,
        sourceVersion: expect.stringMatching(/^[a-f\d]{64}$/),
      }),
    });
    expect(foundation.verifyUserGroupRead.mock.invocationCallOrder[0]).toBeLessThan(
      workOrders.get.mock.invocationCallOrder[0],
    );
  });

  it.each([
    ['denied', false],
    ['unavailable', new Error('synthetic foundation outage')],
  ])(
    'stops on a %s recipient Group check before reading the Work Order',
    async (_case, decision) => {
      const store = {
        createWorkHandoff: jest.fn(),
        getReceivedWorkHandoff: jest.fn(),
        listReceivedWorkHandoffs: jest.fn(),
        listSentWorkHandoffs: jest.fn(),
        listAdministrativeWorkHandoffs: jest.fn(),
        getSentWorkHandoff: jest.fn(),
        getScopedWorkHandoff: jest.fn(),
        claimWorkHandoff: jest.fn(),
        cancelWorkHandoff: jest.fn(),
        pauseWorkHandoff: jest.fn(),
        resumeWorkHandoff: jest.fn(),
        revisePendingWorkHandoff: jest.fn(),
        reassignPendingWorkHandoff: jest.fn(),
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
          drafts: {
            saveWorkHandoffDraft: jest.fn(),
            verifyWorkHandoffDraft: jest.fn(),
            getSentWorkHandoffResult: jest.fn(),
          },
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

describe('runtime handoff configuration', () => {
  function resolver(loadConfig: jest.Mock) {
    const store = {
      createWorkHandoff: jest.fn(),
      getReceivedWorkHandoff: jest.fn(),
      listReceivedWorkHandoffs: jest.fn(),
      listSentWorkHandoffs: jest.fn(),
      listAdministrativeWorkHandoffs: jest.fn(),
      getSentWorkHandoff: jest.fn(),
      getScopedWorkHandoff: jest.fn(),
      claimWorkHandoff: jest.fn(),
      cancelWorkHandoff: jest.fn(),
      pauseWorkHandoff: jest.fn(),
      resumeWorkHandoff: jest.fn(),
      revisePendingWorkHandoff: jest.fn(),
      reassignPendingWorkHandoff: jest.fn(),
      updateWorkHandoff: jest.fn(),
    };
    const workOrders = { get: jest.fn() };
    const foundation = { verifyUserGroupRead: jest.fn() };
    const resolve = createWorkHandoffServiceResolver(
      {
        store,
        drafts: {
          saveWorkHandoffDraft: jest.fn(),
          verifyWorkHandoffDraft: jest.fn(),
          getSentWorkHandoffResult: jest.fn(),
        },
        findRecipient: jest.fn(),
        canUseAgent: jest.fn(),
        loadConfig,
      },
      workOrders,
      foundation,
    );
    return { resolve, loadConfig, store, workOrders, foundation };
  }

  it('keeps handoff unavailable when the deployment config does not explicitly enable it', async () => {
    const f = resolver(
      jest
        .fn()
        .mockResolvedValue({ config: { leafHandoff: { enabled: false, claimLeaseMs: 60_000 } } }),
    );
    await expect(f.resolve()).rejects.toMatchObject({ code: 'WORK_HANDOFF_DISABLED' });
    expect(f.loadConfig).toHaveBeenCalledWith({ baseOnly: true });
    expect(f.store.createWorkHandoff).not.toHaveBeenCalled();
    expect(f.workOrders.get).not.toHaveBeenCalled();
  });

  it('uses the AppService config shape and retries a config outage', async () => {
    const failure = new Error('synthetic config outage');
    const loadConfig = jest
      .fn()
      .mockRejectedValueOnce(failure)
      .mockResolvedValue({ config: { leafHandoff: { enabled: true, claimLeaseMs: 90_000 } } });
    const f = resolver(loadConfig);
    await expect(f.resolve()).rejects.toBe(failure);
    const service = await f.resolve();
    await expect(f.resolve()).resolves.toBe(service);
    expect(loadConfig).toHaveBeenCalledTimes(3);
    expect(loadConfig).toHaveBeenNthCalledWith(3, { baseOnly: true });
  });

  it('applies the lease default when the validated YAML omits it', async () => {
    const f = resolver(jest.fn().mockResolvedValue({ config: { leafHandoff: { enabled: true } } }));
    const service = await f.resolve();
    await expect(f.resolve()).resolves.toBe(service);
  });

  it('honors disabling and lease changes after the config cache is refreshed', async () => {
    const loadConfig = jest
      .fn()
      .mockResolvedValueOnce({ config: { leafHandoff: { enabled: true, claimLeaseMs: 60_000 } } })
      .mockResolvedValueOnce({ config: { leafHandoff: { enabled: false, claimLeaseMs: 60_000 } } })
      .mockResolvedValue({ config: { leafHandoff: { enabled: true, claimLeaseMs: 90_000 } } });
    const f = resolver(loadConfig);
    const first = await f.resolve();
    await expect(f.resolve()).rejects.toMatchObject({ code: 'WORK_HANDOFF_DISABLED' });
    const changed = await f.resolve();
    expect(changed).not.toBe(first);
    await expect(f.resolve()).resolves.toBe(changed);
    expect(loadConfig).toHaveBeenCalledTimes(4);
  });

  it('rejects invalid configured leases instead of constructing an active service', async () => {
    const f = resolver(
      jest.fn().mockResolvedValue({ config: { leafHandoff: { enabled: true, claimLeaseMs: 0 } } }),
    );
    await expect(f.resolve()).rejects.toThrow('INVALID_WORK_HANDOFF_LEASE');
    expect(f.store.createWorkHandoff).not.toHaveBeenCalled();
  });
});
