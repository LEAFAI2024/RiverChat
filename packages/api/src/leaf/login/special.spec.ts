import express from 'express';
import request from 'supertest';
import type { SpecialConversationDependencies } from './special';
import { createSpecialConversationHandler } from './special';

const owner = { tenantId: 'tenant', riverUserId: 'user', leafUserId: 'leaf', sessionId: 'session' };
const room = { type: 'single', groupIds: ['764'] };
const id = 'a0000000-0000-4000-8000-000000000001';
function fixture() {
  const deps: SpecialConversationDependencies = {
    publicOrigin: 'http://localhost',
    context: jest.fn(async () => owner),
    authorize: jest.fn(async () => true),
    isMaster: jest.fn(async () => false),
    modelSpecs: () => ({
      enforce: true,
      prioritize: true,
      list: [
        { name: 'managed', label: 'Managed', preset: { endpoint: 'openAI', model: 'managed' } },
      ],
    }),
    store: {
      agentConversation: jest.fn(async () => id),
      pendingAgentConversation: jest.fn(async () => null),
      normalizeAgentConversation: jest.fn(async () => {}),
      claimAgentConversation: jest.fn(async (_owner, _agent, created) => created),
      releaseNew: jest.fn(async () => {}),
    },
    capture: jest.fn(async () => true),
    save: jest.fn(async (_req, conversation) => ({ conversationId: conversation.conversationId })),
    readNew: jest.fn(async () => {
      const calls = jest.mocked(deps.save).mock.calls;
      return { ...calls[calls.length - 1]?.[1], user: owner.riverUserId };
    }),
    owns: jest.fn(async () => true),
    authorizeClaim: jest.fn(async () => {}),
    removeNew: jest.fn(async () => {}),
  };
  const app = express();
  app.use(express.json());
  app.post('/', createSpecialConversationHandler(deps));
  return {
    deps,
    send: () =>
      request(app).post('/').set('Origin', 'http://localhost').send({ agentId: 'staff', room }),
    app,
  };
}
it('reopens only the authenticated owner and authorized scope fixed conversation', async () => {
  const { deps, send } = fixture();
  expect((await send()).body).toEqual({ conversationId: id });
  expect(deps.store.agentConversation).toHaveBeenCalledWith(owner, 'staff', room);
  expect(deps.save).not.toHaveBeenCalled();
});
it('normalizes a verified v2 binding while retaining its original ID', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null).mockResolvedValueOnce(id);
  jest.mocked(deps.store.pendingAgentConversation).mockResolvedValue(id);
  jest
    .mocked(deps.readNew)
    .mockResolvedValue({ conversationId: id, user: owner.riverUserId, agent_id: 'staff' });
  expect((await send()).body).toEqual({ conversationId: id });
  expect(deps.store.normalizeAgentConversation).toHaveBeenCalledTimes(1);
  expect(deps.save).not.toHaveBeenCalled();
});
it('never normalizes a v2 binding if native ownership cannot be verified', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValue(null);
  jest.mocked(deps.store.pendingAgentConversation).mockResolvedValue(id);
  jest
    .mocked(deps.readNew)
    .mockResolvedValue({ conversationId: id, user: owner.riverUserId, agent_id: 'staff' });
  jest.mocked(deps.owns).mockResolvedValue(false);
  expect((await send()).status).not.toBe(200);
  expect(deps.store.normalizeAgentConversation).not.toHaveBeenCalled();
  expect(deps.save).not.toHaveBeenCalled();
});
it('denies a revoked agent before reading any conversation', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.authorize).mockResolvedValue(false);
  expect((await send()).status).toBe(403);
  expect(deps.store.agentConversation).not.toHaveBeenCalled();
});
it('creates an owner-bound conversation using only the platform model', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.store.claimAgentConversation).mockResolvedValue(id);
  expect((await send()).status).toBe(200);
  expect(deps.save).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ endpoint: 'openAI', model: 'managed' }),
  );
});
it('blocks access if permission changes while opening the conversation', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.authorize).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  expect((await send()).status).toBe(403);
});
it('rejects cross-origin writes', async () => {
  const { app } = fixture();
  expect((await request(app).post('/').send({ agentId: 'staff', room })).status).toBe(403);
});

it('does not compensate a candidate once publication may have committed', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.store.claimAgentConversation).mockRejectedValue(new Error('connection lost'));
  expect((await send()).status).toBe(503);
  expect(deps.removeNew).not.toHaveBeenCalled();
  expect(deps.store.releaseNew).not.toHaveBeenCalled();
});

it('removes only a losing unpublished candidate after a concurrent winner', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.store.claimAgentConversation).mockResolvedValue(id);
  expect((await send()).status).toBe(200);
  const candidate = jest.mocked(deps.save).mock.calls[0][1].conversationId;
  expect(candidate).not.toBe(id);
  expect(deps.removeNew).toHaveBeenCalledWith(expect.anything(), candidate);
  expect(deps.removeNew).not.toHaveBeenCalledWith(expect.anything(), id);
});

it('rolls back a candidate when native persistence fails before publication', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.save).mockRejectedValue(new Error('write failed'));
  expect((await send()).status).toBe(503);
  expect(deps.removeNew).toHaveBeenCalledTimes(1);
  expect(deps.store.claimAgentConversation).not.toHaveBeenCalled();
});

it('routes the configured Master through its existing fixed conversation entry', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.isMaster).mockResolvedValue(true);
  expect((await send()).body).toEqual({ kind: 'master' });
  expect(deps.store.agentConversation).not.toHaveBeenCalled();
});

it('does not publish a binding when the native adapter returns a truthy error result', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.save).mockResolvedValue({ message: 'Error saving conversation' });
  expect((await send()).status).toBe(503);
  expect(deps.store.claimAgentConversation).not.toHaveBeenCalled();
  expect(deps.removeNew).toHaveBeenCalledTimes(1);
});

it('resolves the configured agents model from the authorized server preset', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.store.claimAgentConversation).mockResolvedValue(id);
  deps.modelSpecs = () => ({
    enforce: true,
    prioritize: true,
    list: [
      { name: 'managed', label: 'Managed', preset: { endpoint: 'agents', agent_id: 'base-agent' } },
    ],
  });
  deps.resolvePresetAgentModel = jest.fn(async () => 'server-model');
  expect((await send()).status).toBe(200);
  expect(deps.resolvePresetAgentModel).toHaveBeenCalledWith(expect.anything(), 'base-agent');
  expect(deps.save).toHaveBeenCalledWith(
    expect.anything(),
    expect.objectContaining({ model: 'server-model' }),
  );
});

it('rejects an unavailable preset before creating or publishing a conversation', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  deps.modelSpecs = () => ({
    enforce: true,
    prioritize: true,
    list: [
      { name: 'managed', label: 'Managed', preset: { endpoint: 'agents', agent_id: 'base-agent' } },
    ],
  });
  deps.resolvePresetAgentModel = jest.fn(async () => null);
  expect((await send()).status).toBe(503);
  expect(deps.capture).not.toHaveBeenCalled();
  expect(deps.save).not.toHaveBeenCalled();
  expect(deps.store.claimAgentConversation).not.toHaveBeenCalled();
});

it('does not replace a fixed binding when the native owner query fails', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.owns).mockRejectedValue(new Error('MONGO_UNAVAILABLE'));
  expect((await send()).status).toBe(503);
  expect(deps.save).not.toHaveBeenCalled();
  expect(deps.removeNew).not.toHaveBeenCalled();
  expect(deps.store.claimAgentConversation).not.toHaveBeenCalled();
});

it('does not publish when session, group, scope or agent revalidation fails', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest.mocked(deps.authorizeClaim).mockRejectedValue(new Error('AUTHORITY_CHANGED'));
  jest
    .mocked(deps.store.claimAgentConversation)
    .mockImplementation(async (_owner, _agent, _id, _room, guard) => {
      await guard({} as never);
      return id;
    });
  expect((await send()).status).toBe(503);
  expect(deps.authorizeClaim).toHaveBeenCalledTimes(1);
  expect(deps.removeNew).not.toHaveBeenCalled();
});

it('does not publish a conversation whose saved agent differs from the authorized agent', async () => {
  const { deps, send } = fixture();
  jest.mocked(deps.store.agentConversation).mockResolvedValueOnce(null);
  jest
    .mocked(deps.readNew)
    .mockResolvedValue({ conversationId: id, user: owner.riverUserId, agent_id: 'other' });
  expect((await send()).status).toBe(503);
  expect(deps.store.claimAgentConversation).not.toHaveBeenCalled();
  expect(deps.removeNew).toHaveBeenCalledTimes(1);
});
