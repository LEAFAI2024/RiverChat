import express from 'express';
import { workspaceMasterConversationId, tenantStorage } from '@librechat/data-schemas';
import type { Request } from 'express';
import type { WorkspaceSessionDependencies } from './session';
import { bindNativeDataScope } from '../middleware/tenant';
import { nativePrincipalGuard, resolveNativeRequestTenantId } from '../middleware/tenant';
import { getLeafRequestSessionId, prepareLeafRequestSession } from '../leaf/login/session';
import { createVerifiedLeafRoleScopeResolver } from '../leaf/login/roleScope';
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
  const resolve = (wire = true) =>
    tenantStorage.run(
      { userId, tenantId: 'business-tenant', nativeDataScope: { kind: 'absent' } },
      () =>
        createWorkspaceSessionResolver(deps)(
          req,
          bridge,
          conversations,
          wire ? async (_req, _session, operation) => operation() : (undefined as never),
        ),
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
    expect(bridge.resolveSessionReference).toHaveBeenCalledTimes(1);
  },
);

it('does not accept public Todo proof when durable admission lookup rejects it', async () => {
  const { req, deps, bridge, handoff, resolve } = setup();
  req.body.workspaceHandoff = handoff;
  jest.mocked(deps.store.getWorkspaceHandoff).mockResolvedValue(null);
  expect(await resolve()).toBeUndefined();
  expect(bridge.resolveSessionReference).not.toHaveBeenCalled();
});

it('rejects queued work if the verified role-scope dependency is not wired', async () => {
  const { deps, resolve } = setup();
  await expect(resolve(false)).rejects.toThrow('LEAF_ROLE_SCOPE_UNAVAILABLE');
  expect(deps.canRunTodo).not.toHaveBeenCalled();
  expect(deps.canUseAgent).not.toHaveBeenCalled();
});

it.each(['allow', 'deny-todo', 'deny-agent', 'revoked'] as const)(
  'checks queued Todo and agents under a verified role scope before binding: %s',
  async (result) => {
    const { req, userId, deps, bridge } = setup();
    req.cookies = {};
    const sessionId = 'c'.repeat(64);
    jest.mocked(bridge.resolveSessionReference).mockResolvedValue(sessionId);
    const context = {
      tenantId: 'business-tenant',
      riverUserId: userId,
      leafUserId: '51',
      sessionId,
    };
    jest.mocked(bridge.context).mockImplementation(async () => {
      if (result === 'revoked') throw new Error('SESSION_INVALID');
      return context as never;
    });
    const roleScope = createVerifiedLeafRoleScopeResolver({
      tenantId: 'business-tenant',
      resolveContext: async () => context,
    });
    deps.canRunTodo = jest.fn(async () => {
      expect(getLeafRequestSessionId(req)).toBeUndefined();
      expect(await roleScope(req)).toBe('business-tenant');
      return result !== 'deny-todo';
    });
    deps.canUseAgent = jest.fn(async () => {
      expect(getLeafRequestSessionId(req)).toBeUndefined();
      expect(await roleScope(req)).toBe('business-tenant');
      return result !== 'deny-agent';
    });
    const conversations = { readableIds: jest.fn(async () => [req.body.conversationId]) };
    const execute = () =>
      tenantStorage.run(
        { userId, tenantId: 'business-tenant', nativeDataScope: { kind: 'absent' } },
        () =>
          prepareLeafRequestSession(
            req,
            () =>
              createWorkspaceSessionResolver(deps)(
                req,
                bridge,
                conversations,
                roleScope.withQueuedSession,
              ),
            {
              capturePrincipal: () => nativePrincipalGuard(req),
              readNativeTenant: () => resolveNativeRequestTenantId(req),
            },
          ),
      );
    if (result === 'allow') {
      await expect(execute()).resolves.toBe(sessionId);
      expect(getLeafRequestSessionId(req)).toBe(sessionId);
      expect(deps.canRunTodo).toHaveBeenCalledTimes(1);
      expect(deps.canUseAgent).toHaveBeenCalledTimes(2);
    } else {
      const errors = {
        'deny-todo': 'TODO_WAKE_PERMISSION_REVOKED',
        'deny-agent': 'WORKSPACE_AGENT_FORBIDDEN',
        revoked: 'SESSION_INVALID',
      };
      const expected = errors[result];
      await expect(execute()).rejects.toThrow(expected);
      expect(getLeafRequestSessionId(req)).toBeUndefined();
      await expect(roleScope(req)).rejects.toThrow('LEAF_ROLE_SCOPE_IDENTITY_INVALID');
    }
  },
);
