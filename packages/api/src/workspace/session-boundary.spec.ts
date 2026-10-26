import express from 'express';
import { workspaceMasterConversationId, tenantStorage } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { WorkspaceSessionDependencies } from './session';
import { bindNativeDataScope } from '../middleware/tenant';
import { createWorkspaceSessionResolver } from './session';

function setup() {
  const userId = '507f191e810c19729de860ea';
  const id = workspaceMasterConversationId({ userId });
  const req = Object.create(express.request) as Request;
  Object.assign(req, {
    _isAgentTrigger: true,
    user: {
      id: userId,
      provider: 'leaf',
      idOnTheSource: '51',
      role: 'USER',
      tenantId: 'business-tenant',
    },
    body: {
      conversationId: id,
      agent_id: 'agent_master',
      clientRequestId: 'admission',
      agentContinuationAdmission: {
        source: 'agent-queued-turn',
        sourceId: 'queued-1',
        claimId: 'claim-1',
        claimBy: 'worker',
      },
    },
  });
  bindNativeDataScope(req, { kind: 'absent' });
  const handoff = {
    sourceConversationId: id,
    sourceAgentId: 'agent_master',
    descriptionRevision: 0,
    leafSessionHash: 'a'.repeat(64),
    todo: { id: 'todo-1', occurrenceId: 'b'.repeat(64) },
  };
  const deps: WorkspaceSessionDependencies = {
    store: { getWorkspaceHandoff: jest.fn(async () => handoff) },
    getConversation: jest.fn(async () => ({
      conversationId: id,
      user: userId,
      endpoint: 'agents',
      agent_id: 'agent_master',
      workspaceRole: 'master' as const,
    })),
    getWorkspaceConfig: () => ({ enabled: true, todoWake: { enabled: true } }),
    canUseAgent: jest.fn(async () => true),
    canRunTodo: jest.fn(async () => true),
  };
  const bridge = {
    resolveSessionReference: jest.fn(async () => 'exact-original-session'),
    context: jest.fn(async () => ({ riverUserId: userId, leafUserId: '51' }) as never),
  };
  const conversations = { readableIds: jest.fn(async () => [id]) };
  const resolve = () =>
    tenantStorage.run(
      { userId, tenantId: 'business-tenant', nativeDataScope: { kind: 'absent' } },
      () => createWorkspaceSessionResolver(deps)(req, bridge, conversations),
    );
  return { req, id, userId, deps, bridge, handoff, resolve };
}

it('permits self-Master wake only after the exact durable admission proof and current Todo grant', async () => {
  const { deps, bridge, userId, resolve } = setup();
  expect(await resolve()).toBe('exact-original-session');
  expect(deps.store.getWorkspaceHandoff).toHaveBeenCalledWith(
    { userId },
    expect.objectContaining({
      queuedTurnId: 'queued-1',
      claimId: 'claim-1',
      claimBy: 'worker',
      admissionId: 'admission',
    }),
  );
  expect(bridge.resolveSessionReference).toHaveBeenCalledWith(userId, 'a'.repeat(64));
  expect(deps.canRunTodo).toHaveBeenCalledTimes(1);
});

it('does not authorize an ordinary Master self-dispatch', async () => {
  const { deps, handoff, resolve } = setup();
  const { todo: _todo, ...ordinary } = handoff;
  jest.mocked(deps.store.getWorkspaceHandoff).mockResolvedValue(ordinary);
  await expect(resolve()).rejects.toThrow('WORKSPACE_TARGET_CHANGED');
});

it.each(['grant', 'configuration', 'missing-grant-verifier'])(
  'rejects a scheduled wake at execution when %s is unavailable',
  async (invalid) => {
    const { deps, bridge, resolve } = setup();
    if (invalid === 'grant') deps.canRunTodo = async () => false;
    if (invalid === 'configuration') deps.getWorkspaceConfig = () => ({ enabled: true });
    if (invalid === 'missing-grant-verifier') deps.canRunTodo = undefined;
    await expect(resolve()).rejects.toThrow('TODO_WAKE_PERMISSION_REVOKED');
    expect(bridge.resolveSessionReference).not.toHaveBeenCalled();
  },
);

it('does not accept public Todo proof when durable admission lookup rejects it', async () => {
  const { req, deps, bridge, handoff, resolve } = setup();
  req.body.workspaceHandoff = handoff;
  jest.mocked(deps.store.getWorkspaceHandoff).mockResolvedValue(null);
  expect(await resolve()).toBeUndefined();
  expect(bridge.resolveSessionReference).not.toHaveBeenCalled();
});
