import { workspaceConfigSchema } from 'librechat-data-provider';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import type { WorkspaceDependencies, WorkspaceWindow, WorkspaceScope } from './service';
import { createWorkspaceService } from './service';

const scope = { userId: '507f191e810c19729de860ea', tenantId: 'tenant-a' };
const masterId = workspaceMasterConversationId(scope);
const targetId = '9ca07e2b-c043-4217-b399-8aa91e717209';
const assignment = { conversationId: targetId, descriptionRevision: 3 };

function setup() {
  const master: WorkspaceWindow = {
    conversationId: masterId,
    title: 'LEAF Assistant',
    description: 'Coordinate work',
    descriptionRevision: 0,
    agentId: 'agent_master',
    isMaster: true,
    lastResponseMessageId: 'master-response',
  };
  const target: WorkspaceWindow = {
    conversationId: targetId,
    title: 'Hillcrest complaints',
    description: 'Follow up complaints',
    descriptionRevision: 3,
    agentId: 'agent_work',
    isMaster: false,
    lastResponseMessageId: 'target-response',
  };
  const read = jest.fn(async (_scope: WorkspaceScope, id: string) => {
    if (id === masterId) return master;
    if (id === targetId) return target;
    return null;
  });
  const deps: WorkspaceDependencies = {
    scope,
    config: workspaceConfigSchema.parse({ enabled: true, masterAgentId: 'agent_master' }),
    readableIds: jest.fn(async () => [masterId, targetId]),
    canUseAgent: jest.fn(async () => true),
    enqueue: jest.fn(),
    store: {
      getWorkspaceConversation: read,
      getWorkspaceDispatchReceipt: jest.fn(async () => null),
      ensureMasterConversation: jest.fn(async () => master),
      listWorkspaceConversations: jest.fn(async () => ({ items: [master, target] })),
      updateWorkspaceDescription: jest.fn(),
    },
  };
  return { deps, read, target, master, service: createWorkspaceService(deps) };
}

describe('To-Do window selection before occurrence admission', () => {
  it.each(['agent-master', 'openAI__gpt-4o'])(
    'still rejects an ephemeral Agent ID %s',
    async (agentId) => {
      const { deps, target } = setup();
      target.agentId = agentId;
      await expect(
        createWorkspaceService(deps).resolveWakeTarget(assignment),
      ).rejects.toMatchObject({ code: 'WINDOW_AGENT_UNSUPPORTED' });
      expect(deps.enqueue).not.toHaveBeenCalled();
    },
  );
  it('selects the explicit valid window without reading Master or enqueueing', async () => {
    const { service, deps, read, target } = setup();
    await expect(service.resolveWakeTarget(assignment)).resolves.toEqual({
      destination: 'assigned',
      reason: 'assigned',
      window: target,
    });
    expect(read).not.toHaveBeenCalledWith(scope, masterId);
    expect(deps.enqueue).not.toHaveBeenCalled();
  });

  it('keeps a renamed window bound by stable ID and purpose revision', async () => {
    const { service, target } = setup();
    target.title = 'Renamed';
    expect((await service.resolveWakeTarget(assignment)).window.conversationId).toBe(targetId);
  });

  it('uses the existing fixed Master when no window was assigned', async () => {
    const { service, master, deps } = setup();
    await expect(service.resolveWakeTarget()).resolves.toEqual({
      destination: 'master',
      reason: 'unassigned',
      window: master,
    });
    expect(deps.store.ensureMasterConversation).not.toHaveBeenCalled();
  });

  it('routes a deleted or archived target to Master', async () => {
    const { service, read } = setup();
    read.mockResolvedValueOnce(null);
    expect(await service.resolveWakeTarget(assignment)).toMatchObject({
      destination: 'master',
      reason: 'window_unavailable',
      window: { conversationId: masterId },
    });
  });

  it('routes a changed purpose to Master rather than guessing suitability from its title', async () => {
    const { service, target } = setup();
    target.descriptionRevision++;
    expect(await service.resolveWakeTarget(assignment)).toMatchObject({
      destination: 'master',
      reason: 'purpose_changed',
    });
  });

  it('rejects invalid assignment metadata before reading storage', async () => {
    const { service, read } = setup();
    await expect(
      service.resolveWakeTarget({ ...assignment, descriptionRevision: -1 }),
    ).rejects.toMatchObject({ code: 'INVALID_WAKE_ASSIGNMENT' });
    expect(read).not.toHaveBeenCalled();
  });

  it('does not convert a visibility denial into a Master route', async () => {
    const { deps, read } = setup();
    deps.readableIds = async () => [masterId];
    await expect(createWorkspaceService(deps).resolveWakeTarget(assignment)).rejects.toMatchObject({
      code: 'WINDOW_NOT_FOUND',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('propagates storage outages without falling back', async () => {
    const { service, read } = setup();
    const outage = new Error('storage unavailable');
    read.mockRejectedValueOnce(outage);
    await expect(service.resolveWakeTarget(assignment)).rejects.toBe(outage);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('does not route around a revoked Agent permission', async () => {
    const { deps, read } = setup();
    deps.canUseAgent = async () => false;
    await expect(createWorkspaceService(deps).resolveWakeTarget(assignment)).rejects.toMatchObject({
      code: 'WINDOW_AGENT_FORBIDDEN',
    });
    expect(read).not.toHaveBeenCalledWith(scope, masterId);
  });

  it('requires Master to exist and have a started conversation', async () => {
    const { service, master } = setup();
    delete master.lastResponseMessageId;
    await expect(service.resolveWakeTarget()).rejects.toMatchObject({ code: 'MASTER_NOT_STARTED' });
  });

  it('does not create a replacement Master when its record is absent', async () => {
    const { service, read, deps } = setup();
    read.mockResolvedValueOnce(null);
    await expect(service.resolveWakeTarget()).rejects.toMatchObject({ code: 'WINDOW_NOT_FOUND' });
    expect(deps.store.ensureMasterConversation).not.toHaveBeenCalled();
  });

  it('keeps disabled installations from selecting or creating a destination', async () => {
    const { deps, read } = setup();
    deps.config.enabled = false;
    await expect(createWorkspaceService(deps).resolveWakeTarget(assignment)).rejects.toMatchObject({
      code: 'WORKSPACE_DISABLED',
    });
    expect(read).not.toHaveBeenCalled();
  });

  it('propagates authorization outages rather than interpreting them as an invalid target', async () => {
    const { deps } = setup();
    const outage = new Error('authorization unavailable');
    deps.canUseAgent = async () => {
      throw outage;
    };
    await expect(createWorkspaceService(deps).resolveWakeTarget(assignment)).rejects.toBe(outage);
  });

  it('rejects a window changing during selection', async () => {
    const { service, read, target } = setup();
    read.mockResolvedValueOnce(target).mockResolvedValueOnce({ ...target, descriptionRevision: 4 });
    await expect(service.resolveWakeTarget(assignment)).rejects.toMatchObject({
      code: 'WINDOW_CHANGED',
    });
  });

  it('rechecks the fixed Master after its authorization read', async () => {
    const { service, read, master } = setup();
    read.mockResolvedValueOnce(master).mockResolvedValueOnce({ ...master, agentId: 'agent_other' });
    await expect(service.resolveWakeTarget()).rejects.toMatchObject({ code: 'WINDOW_CHANGED' });
  });

  it('retains the assigned purpose revision when Master changes during its extra read', async () => {
    const { service, read, master } = setup();
    read.mockResolvedValueOnce(master).mockResolvedValueOnce({ ...master, descriptionRevision: 1 });
    await expect(
      service.resolveWakeTarget({ conversationId: masterId, descriptionRevision: 0 }),
    ).rejects.toMatchObject({ code: 'WINDOW_CHANGED' });
  });

  it('rejects a noncanonical window incorrectly marked as Master', async () => {
    const { service, target } = setup();
    target.isMaster = true;
    await expect(service.resolveWakeTarget(assignment)).rejects.toMatchObject({
      code: 'MASTER_IDENTITY_CONFLICT',
    });
  });

  it('rechecks visibility after Agent authorization', async () => {
    const { deps } = setup();
    deps.readableIds = jest
      .fn()
      .mockResolvedValueOnce([masterId, targetId])
      .mockResolvedValueOnce([masterId]);
    await expect(createWorkspaceService(deps).resolveWakeTarget(assignment)).rejects.toMatchObject({
      code: 'WINDOW_NOT_FOUND',
    });
  });
});
