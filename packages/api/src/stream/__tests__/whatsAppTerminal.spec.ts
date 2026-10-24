import { InMemoryEventTransport } from '../implementations/InMemoryEventTransport';
import { buildToolApprovalPayload } from '../../agents/hitl/__fixtures__/approval';
import { composeActionTerminalHandler } from '../../actionGovernance/terminal';
import { InMemoryJobStore } from '../implementations/InMemoryJobStore';
import { GenerationJobManagerClass } from '../GenerationJobManager';
import { buildPendingAction } from '../../agents/hitl/policy';

describe('native WhatsApp terminal audit lifecycle', () => {
  let manager: GenerationJobManagerClass;
  let store: InMemoryJobStore;
  let events: InMemoryEventTransport;
  beforeEach(() => {
    manager = new GenerationJobManagerClass();
    store = new InMemoryJobStore({ ttlAfterComplete: 60000 });
    events = new InMemoryEventTransport();
    manager.configure({
      jobStore: store,
      eventTransport: events,
      cleanupOnComplete: false,
    });
    manager.initialize();
  });
  afterEach(async () => {
    await manager.destroy();
    jest.restoreAllMocks();
  });
  async function marked() {
    const job = await manager.createJob('native-stream', 'owner', 'conversation', {
      initialMetadata: { tenantId: 'tenant', responseMessageId: 'assistant' },
    });
    await store.updateJob('native-stream', { tenantId: 'tenant' }, job.createdAt);
    await manager.updateMetadata('native-stream', { whatsAppActionRun: true }, job.createdAt);
    return job;
  }
  test.each(['complete', 'error', 'aborted'] as const)(
    'a marker arriving after %s durably re-arms retry without publishing a second terminal event',
    async (status) => {
      const job = await store.createJob('late-marker', 'owner', 'conversation', 'tenant');
      await store.transitionStatus('late-marker', {
        from: 'running',
        to: status,
        expectCreatedAt: job.createdAt,
        patch: { completedAt: Date.now() - 2 * 86400000 },
      });
      const audit = jest.fn().mockRejectedValue(new Error('synthetic audit outage'));
      const done = jest.spyOn(events, 'emitDone');
      const failed = jest.spyOn(events, 'emitError');
      manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
      await manager.updateMetadata('late-marker', { whatsAppActionRun: true }, job.createdAt);
      expect(audit).not.toHaveBeenCalled();
      expect(done).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
      await store.cleanup();
      expect(await store.getJob('late-marker')).toMatchObject({
        createdAt: job.createdAt,
        status,
        whatsAppActionRun: true,
        terminalHostActionPending: true,
      });
      expect(await manager.retryTerminalHostAction('late-marker', job.createdAt)).toBe(false);
      expect((await store.getTerminalHostActionJobs()).map((item) => item.streamId)).toContain(
        'late-marker',
      );
      expect(await store.getJob('late-marker')).toHaveProperty('terminalHostActionPending', true);
    },
  );
  test('a late-marker update cannot arm a same-stream replacement epoch', async () => {
    const old = await store.createJob('late-marker-replaced', 'owner', 'conversation', 'tenant');
    const fresh = await store.createJob('late-marker-replaced', 'owner', 'conversation', 'tenant');
    await expect(
      manager.updateMetadata('late-marker-replaced', { whatsAppActionRun: true }, old.createdAt),
    ).rejects.toThrow('WHATSAPP_ACTION_MARKER_NOT_SAVED');
    expect(await store.getJob('late-marker-replaced')).toMatchObject({
      createdAt: fresh.createdAt,
      status: 'running',
    });
    expect(await store.getJob('late-marker-replaced')).not.toHaveProperty('whatsAppActionRun');
    expect(await store.getJob('late-marker-replaced')).not.toHaveProperty(
      'terminalHostActionPending',
    );
  });
  test('a replacement between the late-marker read and CAS never gains the old retry obligation', async () => {
    const job = await store.createJob('late-marker-cas', 'owner', 'conversation', 'tenant');
    await store.transitionStatus('late-marker-cas', {
      from: 'running',
      to: 'aborted',
      expectCreatedAt: job.createdAt,
      patch: { completedAt: Date.now() },
    });
    const transition = store.transitionStatus.bind(store);
    jest.spyOn(store, 'transitionStatus').mockImplementationOnce(async (id, args) => {
      await store.createJob(id, 'owner', 'conversation', 'tenant');
      return transition(id, args);
    });
    await expect(
      manager.updateMetadata('late-marker-cas', { whatsAppActionRun: true }, job.createdAt),
    ).rejects.toThrow('WHATSAPP_ACTION_TERMINAL_RETRY_NOT_SAVED');
    expect(await store.getJob('late-marker-cas')).toMatchObject({
      userId: 'owner',
      status: 'running',
    });
    expect(await store.getJob('late-marker-cas')).not.toHaveProperty('terminalHostActionPending');
    expect((await store.getJob('late-marker-cas'))?.createdAt).not.toBe(job.createdAt);
  });
  test('a marker without a trusted epoch fails before any metadata write', async () => {
    const write = jest.spyOn(store, 'updateJob');
    await expect(manager.updateMetadata('no-runtime', { whatsAppActionRun: true })).rejects.toThrow(
      'WHATSAPP_ACTION_MARKER_EPOCH_REQUIRED',
    );
    expect(write).not.toHaveBeenCalled();
  });
  test('a store that falsely acknowledges a late arm cannot make the marker operation succeed', async () => {
    const job = await store.createJob('late-marker-lost-arm', 'owner', 'conversation', 'tenant');
    await store.transitionStatus('late-marker-lost-arm', {
      from: 'running',
      to: 'aborted',
      expectCreatedAt: job.createdAt,
      patch: { completedAt: Date.now() },
    });
    jest.spyOn(store, 'transitionStatus').mockResolvedValueOnce(true);
    await expect(
      manager.updateMetadata('late-marker-lost-arm', { whatsAppActionRun: true }, job.createdAt),
    ).rejects.toThrow('WHATSAPP_ACTION_TERMINAL_RETRY_NOT_SAVED');
  });
  test('cancel CAS keeps the hook pending on failure and retries the exact generation without a pending payload', async () => {
    const legacy = jest.fn();
    const audit = jest
      .fn()
      .mockRejectedValueOnce(new Error('audit down'))
      .mockResolvedValue(undefined);
    manager.setTerminalHostActionHandler(composeActionTerminalHandler(legacy, audit));
    const job = await marked();
    expect((await manager.getJob('native-stream'))?.metadata.whatsAppActionRun).toBe(true);
    const pendingAtCas: boolean[] = [];
    const transition = store.transitionStatusAndDrainSteers.bind(store);
    jest.spyOn(store, 'transitionStatusAndDrainSteers').mockImplementation(async (...args) => {
      const result = await transition(...args);
      pendingAtCas.push((await store.getJob('native-stream'))?.terminalHostActionPending === true);
      return result;
    });
    expect(
      await manager.abortJob('native-stream', { expectedCreatedAt: job.createdAt }),
    ).toMatchObject({ success: true });
    expect(pendingAtCas).toEqual([true]);
    expect(await store.getJob('native-stream')).toMatchObject({
      status: 'aborted',
      whatsAppActionRun: true,
      terminalHostActionPending: true,
    });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({
        createdAt: job.createdAt,
        userId: 'owner',
        tenantId: 'tenant',
        responseMessageId: 'assistant',
        conversationId: 'conversation',
      }),
    );
    expect(legacy).not.toHaveBeenCalled();
    expect(await manager.retryTerminalHostAction('native-stream', job.createdAt)).toBe(true);
    expect(await store.getJob('native-stream')).not.toHaveProperty('terminalHostActionPending');
    expect(await manager.retryTerminalHostAction('native-stream', job.createdAt)).toBe(false);
    expect(audit).toHaveBeenCalledTimes(2);
  });
  test('expiry clears the pending tool payload but retains source identity and failed audit for recovery', async () => {
    const audit = jest
      .fn()
      .mockRejectedValueOnce(new Error('audit down'))
      .mockResolvedValue(undefined);
    const scheduled = jest.fn().mockResolvedValue(undefined);
    manager.setApprovalExpiredHandler(scheduled);
    manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
    const job = await marked();
    const action = buildPendingAction(
      buildToolApprovalPayload([
        {
          name: 'leaf_company_whatsapp_send',
          arguments: { text: 'synthetic' },
          tool_call_id: 'call',
        },
      ]),
      { streamId: 'native-stream', conversationId: 'conversation' },
    );
    expect(
      await manager.approvals.pause('native-stream', action, { expectedCreatedAt: job.createdAt }),
    ).toBe(true);
    expect(await manager.expireApproval('native-stream', action.actionId, job.createdAt)).toBe(
      true,
    );
    expect(scheduled).toHaveBeenCalledTimes(1);
    const terminal = await store.getJob('native-stream');
    expect(terminal).toMatchObject({
      status: 'aborted',
      terminalHostActionPending: true,
      whatsAppActionRun: true,
      responseMessageId: 'assistant',
    });
    expect(terminal).not.toHaveProperty('pendingAction');
    expect(await manager.retryTerminalHostAction('native-stream', job.createdAt)).toBe(true);
    expect(audit).toHaveBeenCalledTimes(2);
  });
  test('a marker published after the manager read is honored by the live store terminal CAS', async () => {
    const audit = jest.fn().mockResolvedValue(undefined);
    manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
    const job = await manager.createJob('native-stream', 'owner', 'conversation');
    const transition = store.transitionStatusAndDrainSteers.bind(store);
    jest.spyOn(store, 'transitionStatusAndDrainSteers').mockImplementationOnce(async (...args) => {
      await store.updateJob('native-stream', { whatsAppActionRun: true }, job.createdAt);
      return transition(...args);
    });
    await manager.abortJob('native-stream', { expectedCreatedAt: job.createdAt });
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ whatsAppActionRun: true, status: 'aborted' }),
    );
  });
  test('expiry carries a marker published between its snapshot and winning CAS to the handler', async () => {
    const audit = jest.fn().mockResolvedValue(undefined);
    manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
    const job = await manager.createJob('native-stream', 'owner', 'conversation');
    const action = buildPendingAction(
      buildToolApprovalPayload([
        { name: 'leaf_company_whatsapp_send', arguments: {}, tool_call_id: 'call' },
      ]),
      { streamId: 'native-stream', conversationId: 'conversation' },
    );
    await manager.approvals.pause('native-stream', action, { expectedCreatedAt: job.createdAt });
    const transition = store.transitionStatus.bind(store);
    jest.spyOn(store, 'transitionStatus').mockImplementationOnce(async (...args) => {
      await store.updateJob('native-stream', { whatsAppActionRun: true }, job.createdAt);
      return transition(...args);
    });
    await manager.expireApproval('native-stream', action.actionId, job.createdAt);
    expect(audit).toHaveBeenCalledWith(
      expect.objectContaining({ whatsAppActionRun: true, createdAt: job.createdAt }),
    );
    expect(await store.getJob('native-stream')).not.toHaveProperty('terminalHostActionPending');
  });
  test('a missing callback never clears a marked terminal obligation', async () => {
    const job = await marked();
    await manager.abortJob('native-stream', { expectedCreatedAt: job.createdAt });
    expect(await store.getJob('native-stream')).toMatchObject({ terminalHostActionPending: true });
    expect(await manager.retryTerminalHostAction('native-stream', job.createdAt)).toBe(false);
    expect(await store.getJob('native-stream')).toMatchObject({ terminalHostActionPending: true });
  });
  test('store-won stale expiry survives cleanup until the callback acknowledges', async () => {
    const job = await marked();
    await store.transitionStatus('native-stream', {
      from: 'running',
      to: 'requires_action',
      expectCreatedAt: job.createdAt,
      patch: { pendingActionId: 'lost-payload' },
    });
    await store.cleanup();
    const terminal = await store.getJob('native-stream');
    expect(terminal).toMatchObject({
      status: 'aborted',
      terminalHostActionPending: true,
      whatsAppActionRun: true,
    });
    const audit = jest.fn().mockResolvedValue(undefined);
    manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
    expect(await manager.retryTerminalHostAction('native-stream', job.createdAt)).toBe(true);
    expect(audit).toHaveBeenCalledTimes(1);
  });
  test('a replaced generation cannot be stopped or acknowledged through an old epoch', async () => {
    const old = await marked();
    const fresh = await store.createJob('native-stream', 'owner', 'conversation', 'tenant');
    const audit = jest.fn();
    manager.setTerminalHostActionHandler(composeActionTerminalHandler(jest.fn(), audit));
    expect(
      await manager.abortJob('native-stream', { expectedCreatedAt: old.createdAt }),
    ).toMatchObject({ success: false, failureReason: 'generation_replaced' });
    expect(await manager.retryTerminalHostAction('native-stream', old.createdAt)).toBe(false);
    expect((await store.getJob('native-stream'))?.createdAt).toBe(fresh.createdAt);
    expect(audit).not.toHaveBeenCalled();
  });
});
