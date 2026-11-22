import express from 'express';
import request from 'supertest';
import { workspaceMasterConversationId } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { Request } from 'express';
import type { WorkspaceHandlerDependencies } from './handlers';
import { createWorkspaceHandlers } from './handlers';

const scope = { userId: '507f191e810c19729de860ea', tenantId: 'tenant-a' };
const masterId = workspaceMasterConversationId(scope);
function setup() {
  const conversation = {
    conversationId: masterId,
    title: 'LEAF Assistant',
    description: '',
    descriptionRevision: 0,
    isMaster: true,
    agentId: 'agent_master',
    lastResponseMessageId: 'master-response',
  };
  const deps: WorkspaceHandlerDependencies = {
    isTodoWakeReady: () => true,
    store: {
      getWorkspaceDispatchReceipt: jest.fn(async () => null),
      ensureMasterConversation: jest.fn(async () => conversation),
      getWorkspaceConversation: jest.fn(async () => conversation),
      listWorkspaceConversations: jest.fn(async () => ({ items: [conversation] })),
      updateWorkspaceDescription: jest.fn(async () => ({
        status: 'updated' as const,
        conversation,
      })),
    },
    getConfig: () => ({ enabled: true, masterAgentId: 'agent_master' }),
    getScope: () => scope,
    readableIds: async () => [masterId],
    canUseAgent: async () => true,
    queueDependencies: () => ({ methods: {} as never, lifecycle: {} as never }),
    runQueueStorage: async (operation) => await operation(),
    captureConversation: async () => true,
  };
  const app = express();
  app.use(express.json());
  const handlers = createWorkspaceHandlers(deps);
  app.get('/settings', handlers.settings);
  app.post('/master', handlers.ensureMaster);
  app.get('/windows', handlers.list);
  app.patch('/windows/:id', handlers.update);
  app.post('/dispatch', handlers.dispatch);
  app.delete('/convos', handlers.protectMaster, (_req, res) => {
    res.sendStatus(204);
  });
  return { app, deps, handlers };
}
describe('Workspace HTTP boundary', () => {
  it('binds a scheduled Master wake to the verified native principal rather than public authority input', async () => {
    const { deps, handlers } = setup();
    deps.getConfig = () => ({
      enabled: true,
      masterAgentId: 'agent_master',
      todoWake: { enabled: true },
    });
    const createdAt = new Date('2026-10-01T00:00:00Z');
    const req = {
      user: { id: scope.userId, provider: 'local', tenantId: scope.tenantId, createdAt },
    } as unknown as Request;
    const binding = await handlers.bindTodoExecution(req);
    expect(binding).toEqual({
      channel: 'chat',
      masterAgentId: 'agent_master',
      principalCreatedAt: createdAt.toISOString(),
      identityTenantId: scope.tenantId,
    });
    expect(binding).not.toHaveProperty('leafSessionHash');
  });
  it('rejects wake creation when the producer is disabled or the principal has no verified creation epoch', async () => {
    const { deps, handlers } = setup();
    const req = { user: { id: scope.userId, provider: 'local' } } as unknown as Request;
    await expect(handlers.bindTodoExecution(req)).rejects.toThrow('TODO_WAKE_DISABLED');
    deps.getConfig = () => ({ enabled: true, todoWake: { enabled: true } });
    await expect(handlers.bindTodoExecution(req)).rejects.toThrow('TODO_PRINCIPAL_UNVERIFIED');
  });
  it('binds a fixed Special Agent chat when selected and defaults every other chat to Master', async () => {
    const { deps, handlers } = setup();
    deps.getConfig = () => ({
      enabled: true,
      masterAgentId: 'agent_master',
      todoWake: { enabled: true },
    });
    const special = {
      conversationId: '9ca07e2b-c043-4217-b399-8aa91e717210',
      title: 'Purchase Agent',
      description: 'Help with purchasing reminders',
      descriptionRevision: 2,
      isMaster: false,
      agentId: 'agent_purchase',
      lastResponseMessageId: 'purchase-response',
    };
    deps.readableIds = async () => [masterId, special.conversationId];
    jest.mocked(deps.store.getWorkspaceConversation).mockImplementation(async (_scope, id) => {
      if (id === masterId)
        return {
          conversationId: masterId,
          title: 'LEAF Assistant',
          description: '',
          descriptionRevision: 0,
          isMaster: true,
          agentId: 'agent_master',
          lastResponseMessageId: 'master-response',
        };
      return id === special.conversationId ? special : null;
    });
    const createdAt = new Date('2026-10-01T00:00:00Z');
    const req = {
      body: { conversationId: special.conversationId },
      user: {
        id: scope.userId,
        provider: 'leaf',
        tenantId: scope.tenantId,
        createdAt,
      },
      cookies: { leaf_bridge: 'verified-leaf-session' },
    } as unknown as Request;
    const specialResponse = {
      locals: { leafSpecialAgentId: 'agent_purchase' },
    } as unknown as Response;

    await expect(
      handlers.bindTodoWakeExecution(
        req,
        specialResponse,
        special.conversationId,
        'agent_purchase',
      ),
    ).resolves.toMatchObject({
      assignment: {
        conversationId: special.conversationId,
        descriptionRevision: 2,
        agentId: 'agent_purchase',
      },
    });

    const regularResponse = { locals: { leafSpecialAgentId: null } } as unknown as Response;
    await expect(
      handlers.bindTodoWakeExecution(req, regularResponse, 'ordinary-chat', 'ordinary-agent'),
    ).resolves.toMatchObject({ masterAgentId: 'agent_master' });
    const binding = await handlers.bindTodoWakeExecution(
      req,
      regularResponse,
      'ordinary-chat',
      'ordinary-agent',
    );
    expect(binding.assignment).toBeUndefined();
  });
  it('reports valid empty query results as items, not a read failure', async () => {
    const { app, deps } = setup();
    jest.mocked(deps.store.listWorkspaceConversations).mockResolvedValueOnce({ items: [] });
    const response = await request(app).get('/windows').expect(200);
    expect(response.body).toEqual({ items: [] });
  });
  it('rejects query arrays and unexpected query inputs', async () => {
    const { app } = setup();
    const duplicate = await request(app)
      .get('/windows?search=a&search=b')
      .expect(400, { code: 'INVALID_WORKSPACE_QUERY' });
    const unexpected = await request(app)
      .get('/windows?userId=someone-else')
      .expect(400, { code: 'INVALID_WORKSPACE_QUERY' });
    expect(duplicate.body).toEqual({ code: 'INVALID_WORKSPACE_QUERY' });
    expect(unexpected.body).toEqual({ code: 'INVALID_WORKSPACE_QUERY' });
  });
  it('returns a non-success safe code when storage fails', async () => {
    const { app, deps } = setup();
    jest
      .mocked(deps.store.listWorkspaceConversations)
      .mockRejectedValueOnce(new Error('secret SQL payload'));
    const response = await request(app).get('/windows').expect(503);
    expect(response.body).toEqual({ code: 'WORKSPACE_UNAVAILABLE' });
    expect(response.text).not.toContain('secret');
  });
  it('blocks deletion of the reserved Master before normal deletion executes', async () => {
    const { app } = setup();
    const response = await request(app)
      .delete('/convos')
      .send({ arg: { conversationId: masterId } })
      .expect(409, { code: 'MASTER_CONVERSATION_PROTECTED' });
    expect(response.body).toEqual({ code: 'MASTER_CONVERSATION_PROTECTED' });
  });
  it('does not claim successful bootstrap when LEAF binding failed', async () => {
    const { deps } = setup();
    deps.captureConversation = async (_req, res) => {
      res.status(403).json({ code: 'ROOM_SELECTION_REQUIRED' });
      return false;
    };
    const app = express();
    app.use(express.json());
    app.post('/master', createWorkspaceHandlers(deps).ensureMaster);
    const response = await request(app).post('/master').send({}).expect(403);
    expect(response.body).toEqual({ code: 'ROOM_SELECTION_REQUIRED' });
  });
});
