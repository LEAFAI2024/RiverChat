import { workspaceConfigSchema } from 'librechat-data-provider';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import type { WorkspaceDependencies, WorkspaceStore, WorkspaceWindow } from './service';
import { decodeWorkspaceInstruction } from './instruction';
import { createWorkspaceService } from './service';

const owner = { userId: '507f191e810c19729de860ea', tenantId: 'tenant-a' };
const MASTER = workspaceMasterConversationId(owner);
const TARGET = '9ca07e2b-c043-4217-b399-8aa91e717209';
const coordinator: WorkspaceWindow = {
  conversationId: MASTER,
  title: 'Coordinator',
  description: '',
  descriptionRevision: 0,
  agentId: 'agent_master',
  isMaster: true,
};
const target: WorkspaceWindow = {
  conversationId: TARGET,
  title: 'Hillcrest complaints',
  description: 'Follow up complaints',
  descriptionRevision: 3,
  agentId: 'agent_work',
  isMaster: false,
  lastResponseMessageId: 'last-assistant',
};
const queued = {
  conversationId: TARGET,
  receipt: {
    conversationId: TARGET,
    queuedTurnId: 'queued-1',
    parentMessageId: 'last-assistant',
    clientRequestId: 'request-1',
    text: 'work',
    priority: false,
    status: 'queued' as const,
    revision: 1,
    createdAt: '2026-10-26T00:00:00.000Z',
    updatedAt: '2026-10-26T00:00:00.000Z',
  },
};

function setup() {
  const store: WorkspaceStore = {
    getWorkspaceDispatchReceipt: jest.fn(async () => null),
    ensureMasterConversation: jest.fn(async () => coordinator),
    getWorkspaceConversation: jest.fn(async (_scope, id) => {
      if (id === MASTER) return coordinator;
      if (id === TARGET) return target;
      return null;
    }),
    listWorkspaceConversations: jest.fn(async () => ({ items: [coordinator, target] })),
    updateWorkspaceDescription: jest.fn(async () => ({
      status: 'updated' as const,
      conversation: target,
    })),
  };
  const enqueue = jest.fn<
    ReturnType<WorkspaceDependencies['enqueue']>,
    Parameters<WorkspaceDependencies['enqueue']>
  >();
  enqueue.mockResolvedValue(queued);
  const deps: WorkspaceDependencies = {
    store,
    scope: owner,
    config: workspaceConfigSchema.parse({ enabled: true, masterAgentId: 'agent_master' }),
    readableIds: jest.fn(async () => [MASTER, TARGET]),
    canUseAgent: jest.fn(async () => true),
    enqueue,
  };
  return { deps, store, enqueue, service: createWorkspaceService(deps) };
}
const instruction = {
  sourceConversationId: MASTER,
  targetConversationId: TARGET,
  descriptionRevision: 3,
  instruction: 'Review the complaint and ask me before contacting anyone.',
  clientRequestId: 'one-request',
};

describe('Master workspace authorization and dispatch', () => {
  it('does not provision an inferred Agent when the explicit saved Agent is missing', async () => {
    const { deps, store } = setup();
    delete deps.config.masterAgentId;
    jest.mocked(store.getWorkspaceConversation).mockResolvedValueOnce(null);
    await expect(createWorkspaceService(deps).ensureMaster()).rejects.toMatchObject({
      code: 'MASTER_AGENT_REQUIRED',
    });
    expect(store.ensureMasterConversation).not.toHaveBeenCalled();
  });
  it('keeps disabled installations from writing Master records', async () => {
    const { deps, store } = setup();
    deps.config.enabled = false;
    await expect(createWorkspaceService(deps).ensureMaster()).rejects.toMatchObject({
      code: 'WORKSPACE_DISABLED',
    });
    expect(store.ensureMasterConversation).not.toHaveBeenCalled();
  });
  it('binds only the explicitly selected accessible saved Agent during first setup', async () => {
    const { deps, store } = setup();
    delete deps.config.masterAgentId;
    jest.mocked(store.getWorkspaceConversation).mockResolvedValueOnce(null);
    const result = await createWorkspaceService(deps).ensureMaster('agent_master');
    expect(result).toEqual(coordinator);
    expect(deps.canUseAgent).toHaveBeenCalledWith('agent_master');
    expect(store.ensureMasterConversation).toHaveBeenCalledWith(deps.scope, {
      agentId: 'agent_master',
      title: 'LEAF Assistant',
    });
  });
  it('rejects a denied setup Agent without creating a Master', async () => {
    const { deps, store } = setup();
    delete deps.config.masterAgentId;
    jest.mocked(store.getWorkspaceConversation).mockResolvedValueOnce(null);
    deps.canUseAgent = async () => false;
    await expect(createWorkspaceService(deps).ensureMaster('agent_private')).rejects.toMatchObject({
      code: 'MASTER_AGENT_FORBIDDEN',
    });
    expect(store.ensureMasterConversation).not.toHaveBeenCalled();
  });
  it('does not replace an existing Master binding through setup', async () => {
    const { deps, store } = setup();
    delete deps.config.masterAgentId;
    jest.mocked(store.getWorkspaceConversation).mockResolvedValueOnce(coordinator);
    await expect(createWorkspaceService(deps).ensureMaster('agent_other')).rejects.toMatchObject({
      code: 'MASTER_AGENT_CHANGED',
    });
    expect(store.ensureMasterConversation).not.toHaveBeenCalled();
  });
  it('passes the exact scoped visibility filter before database pagination', async () => {
    const { service, store, deps } = setup();
    await service.list({ search: 'complaints' });
    expect(store.listWorkspaceConversations).toHaveBeenCalledWith(deps.scope, {
      search: 'complaints',
      limit: 30,
      allowedConversationIds: [MASTER, TARGET],
    });
  });
  it('rejects a list when visibility changed during the read', async () => {
    const { deps } = setup();
    deps.readableIds = jest
      .fn()
      .mockResolvedValueOnce([MASTER, TARGET])
      .mockResolvedValueOnce([MASTER]);
    await expect(createWorkspaceService(deps).list()).rejects.toMatchObject({
      code: 'WORKSPACE_ACCESS_CHANGED',
    });
  });
  it('does not read a target outside the authorized conversation IDs', async () => {
    const { deps, store, enqueue } = setup();
    deps.readableIds = async () => [MASTER];
    await expect(createWorkspaceService(deps).dispatch(instruction)).rejects.toMatchObject({
      code: 'WINDOW_NOT_FOUND',
    });
    expect(store.getWorkspaceConversation).not.toHaveBeenCalledWith(deps.scope, TARGET);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('keeps a strict Special Agent wake on its exact Agent and never falls back to Master', async () => {
    const { deps, store, service } = setup();
    await expect(
      service.resolveWakeTarget({
        conversationId: TARGET,
        descriptionRevision: 3,
        agentId: 'agent_work',
      }),
    ).resolves.toMatchObject({ destination: 'assigned', window: { agentId: 'agent_work' } });

    await expect(
      service.resolveWakeTarget({
        conversationId: TARGET,
        descriptionRevision: 3,
        agentId: 'agent_replaced',
      }),
    ).rejects.toMatchObject({ code: 'WINDOW_AGENT_CHANGED' });

    await expect(
      service.resolveWakeTarget({
        conversationId: MASTER,
        descriptionRevision: 0,
        agentId: 'agent_master',
      }),
    ).rejects.toMatchObject({ code: 'WINDOW_AGENT_CHANGED' });

    jest.mocked(store.getWorkspaceConversation).mockClear();
    jest.mocked(store.getWorkspaceConversation).mockResolvedValue(null);
    await expect(
      service.resolveWakeTarget({
        conversationId: TARGET,
        descriptionRevision: 3,
        agentId: 'agent_work',
      }),
    ).rejects.toMatchObject({ code: 'WINDOW_NOT_FOUND' });
    expect(store.getWorkspaceConversation).not.toHaveBeenCalledWith(deps.scope, MASTER);
  });
  it('does not route a strict Special Agent wake to Master when its stored purpose changes', async () => {
    const { deps, store, service } = setup();
    jest.mocked(store.getWorkspaceConversation).mockResolvedValueOnce({
      ...target,
      descriptionRevision: 4,
    });
    await expect(
      service.resolveWakeTarget({
        conversationId: TARGET,
        descriptionRevision: 3,
        agentId: 'agent_work',
      }),
    ).rejects.toMatchObject({ code: 'WINDOW_CHANGED' });
    expect(store.getWorkspaceConversation).not.toHaveBeenCalledWith(deps.scope, MASTER);
  });
  it('rejects a non-Master source without enqueueing', async () => {
    const { service, enqueue } = setup();
    await expect(
      service.dispatch({ ...instruction, sourceConversationId: TARGET }),
    ).rejects.toMatchObject({ code: 'MASTER_REQUIRED' });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('does not dispatch to a repurposed window', async () => {
    const { service, enqueue } = setup();
    await expect(
      service.dispatch({ ...instruction, descriptionRevision: 2 }),
    ).rejects.toMatchObject({ code: 'WINDOW_DESCRIPTION_CHANGED' });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('checks current target Agent access instead of trusting a window description', async () => {
    const { deps, enqueue } = setup();
    deps.canUseAgent = async (id) => id === 'agent_master';
    await expect(createWorkspaceService(deps).dispatch(instruction)).rejects.toMatchObject({
      code: 'WINDOW_AGENT_FORBIDDEN',
    });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('keeps transient queue failure as failure rather than returning a completed record', async () => {
    const { service, enqueue } = setup();
    enqueue.mockRejectedValueOnce(new Error('storage outage'));
    await expect(service.dispatch(instruction)).rejects.toThrow('storage outage');
  });
  it('preserves host provenance and a stable retry identity', async () => {
    const { service, enqueue } = setup();
    await service.dispatch(instruction);
    await service.dispatch(instruction);
    const first = enqueue.mock.calls[0][0];
    expect(first).toEqual(enqueue.mock.calls[1][0]);
    expect(first.parentMessageId).toBe('last-assistant');
    expect(first.workspaceHandoff).toEqual({
      sourceConversationId: MASTER,
      sourceAgentId: 'agent_master',
      descriptionRevision: 3,
    });
    expect(decodeWorkspaceInstruction(first.text)).toMatchObject({
      source: 'same-owner-master-handoff',
      instruction: instruction.instruction,
    });
  });
  it('returns an accepted receipt before reapplying mutable purpose and Agent execution gates', async () => {
    const { deps, enqueue } = setup();
    deps.replay = jest.fn(async () => queued);
    deps.canUseAgent = async () => false;
    const result = await createWorkspaceService(deps).dispatch({
      ...instruction,
      descriptionRevision: 2,
    });
    expect(result).toEqual(queued);
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('replays an accepted receipt without requiring an archived target to remain executable', async () => {
    const { deps, store, enqueue } = setup();
    deps.replay = jest.fn(async () => queued);
    jest.mocked(store.getWorkspaceConversation).mockResolvedValue(null);
    expect(await createWorkspaceService(deps).dispatch(instruction)).toEqual(queued);
    expect(store.getWorkspaceConversation).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });
  it.each(['"', '\\', '\u0001'])(
    'fits a configured maximum instruction containing %p in the real queue text budget',
    async (character) => {
      const { deps, enqueue } = setup();
      deps.config.maxDispatchLength = 12000;
      const body = character.repeat(12000);
      await createWorkspaceService(deps).dispatch({ ...instruction, instruction: body });
      const encoded = enqueue.mock.calls[0][0].text;
      expect(encoded.length).toBeLessThanOrEqual(16000);
      expect(decodeWorkspaceInstruction(encoded)?.instruction).toBe(body);
    },
  );
  it('rejects NUL before the queue can sanitize and change the immutable instruction', async () => {
    const { service, enqueue } = setup();
    await expect(
      service.dispatch({ ...instruction, instruction: 'Review\0this' }),
    ).rejects.toMatchObject({ code: 'INVALID_WORKSPACE_DISPATCH' });
    expect(enqueue).not.toHaveBeenCalled();
  });
  it('reports concurrent purpose changes without overwriting the newer purpose', async () => {
    const { service, store } = setup();
    jest.mocked(store.updateWorkspaceDescription).mockResolvedValueOnce({ status: 'conflict' });
    await expect(
      service.updateDescription(TARGET, { description: 'New purpose', revision: 2 }),
    ).rejects.toMatchObject({ code: 'WINDOW_DESCRIPTION_CHANGED' });
  });
});
