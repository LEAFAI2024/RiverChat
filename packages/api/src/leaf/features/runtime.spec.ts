import express from 'express';
import request from 'supertest';
import type { IUser, IRole, TenantContext } from '@librechat/data-schemas';
import type { Request, Response, RequestHandler } from 'express';
import { notebookModel, saveNotebookNote } from '../../notebook/handlers';
import { createLeafWorkAssistantTools } from '../work/assistant-tools';
import { createWhatsAppRuntime } from '../whatsapp/runtime';
import { createNotebookTools } from '../../notebook/tools';
import { registerShutdownTask } from '../../app/shutdown';
import { getLeafFeatureAuthorizer } from './permissions';
import { createLeafRuntime } from '../login/runtime';
import { LeafWorkService } from '../work/service';
import { LeafRemoteClient } from '../mcp/tools';
import { LeafWorkStore } from '../work/store';

jest.mock('pg', () => ({
  Pool: jest.fn(() => ({
    on: jest.fn(),
    end: jest.fn(),
    query: jest.fn().mockResolvedValue({ rows: [], rowCount: 0 }),
  })),
}));
jest.mock('../../app/shutdown', () => ({ registerShutdownTask: jest.fn() }));
jest.mock('../foundation/service', () => ({ LeafFoundation: jest.fn(() => ({})) }));
jest.mock('../foundation/client', () => ({ AccessRightClient: jest.fn() }));
jest.mock('../login/client', () => ({ LeafLoginClient: jest.fn() }));
jest.mock('../login/bridge', () => ({
  LeafLoginBridge: jest.fn(() => ({
    bootstrap: jest.fn(),
    context: jest.fn(),
    sessionContext: jest.fn(async () => ({
      context: {
        tenantId: 'test-tenant',
        riverUserId: 'test-river-user',
        leafUserId: '61',
        sessionId: 'a'.repeat(64),
      },
      verifiedName: 'Test User',
    })),
  })),
}));
jest.mock('../login/drafts', () => ({ LeafDraftStore: jest.fn(() => ({ bootstrap: jest.fn() })) }));
jest.mock('../login/conversations', () => ({
  LeafConversationStore: jest.fn(() => ({ bootstrap: jest.fn() })),
}));
jest.mock('../login/composer', () => ({
  LeafComposerStore: jest.fn(() => ({ bootstrap: jest.fn() })),
}));
jest.mock('../login/history', () => ({ createLeafHistory: jest.fn() }));
jest.mock('../login/http', () => ({
  LEAF_SESSION_COOKIE: 'leaf_bridge',
  createLeafRouter: () => jest.requireActual<typeof import('express')>('express').Router(),
}));
jest.mock('../work/client', () => ({ LeafWorkClient: jest.fn() }));
jest.mock('../work/store', () => ({
  LeafWorkStore: jest.fn(() => ({
    bootstrap: jest.fn(),
    getTask: jest.fn(),
    search: jest.fn(),
    getWorkOrder: jest.fn(),
    workOrderReferences: jest.fn(),
    capturedWorkOrderIds: jest.fn(),
    withAuthorizedGroupRead: jest.fn(),
  })),
}));
jest.mock('../work/service', () => ({
  LeafWorkService: jest.fn(() => ({
    capturedTaskCountsByGroup: jest.fn(),
    assistantSummary: jest.fn(),
    localWorkDateSummary: jest.fn(),
  })),
}));
jest.mock('../workorders/service', () => ({ WorkOrderService: jest.fn() }));
jest.mock('../whatsapp/runtime', () => ({
  createWhatsAppRuntime: jest.fn(() => ({
    router: jest.requireActual<typeof import('express')>('express').Router(),
    start: jest.fn(),
    stop: jest.fn(),
    assertTranscriptionEnabled: jest.fn(),
  })),
}));
jest.mock('../contacts/http', () => ({
  createContactsRouter: () => jest.requireActual<typeof import('express')>('express').Router(),
}));
jest.mock('../contacts/runtime', () => ({
  createCommunityContactsRuntime: () =>
    jest.requireActual<typeof import('express')>('express').Router(),
}));
jest.mock('../../notebook/handlers', () => ({
  notebookModel: jest.fn(),
  saveNotebookNote: jest.fn(),
  serializeNotebook: jest.fn(),
}));

const bits = { USE: true, READ: true, CREATE: true, UPDATE: true, DELETE: true };
const user = { id: '507f1f77bcf86cd799439011', role: 'TEST', provider: 'leaf' } as IUser;
const auth: RequestHandler = (req, _res, next) => {
  req.user = user;
  next();
};
const shutdown = jest.mocked(registerShutdownTask);
function setup(permissions: object, failedLookup = false) {
  const getRoleByName = jest.fn(async () => {
    if (failedLookup) throw new Error('Role database unavailable');
    return { name: 'TEST', permissions } as IRole;
  });
  const runtime = createLeafRuntime({
    env: {
      LEAF_LOGIN_ENABLED: 'true',
      LEAF_PUBLIC_ORIGIN: 'http://localhost',
      LEAF_SESSION_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      LEAF_SESSION_TTL_MS: '60000',
      LEAF_DATABASE_URL: 'postgresql://test.invalid/test',
      LEAF_ACCESS_MCP_KEY: 'test-only',
      LEAF_ACCESS_MCP_URL: 'https://test.invalid/api/mcp',
      LEAF_TENANT_ID: 'test-tenant',
      LEAF_LOGIN_API_BASE: 'https://test.invalid',
      LEAF_LOGIN_APP_SECRET: 'test-only',
      LEAF_WORK_ASSISTANT_TOOLS: 'true',
      LEAF_ALL_MCP_TOOLS: 'true',
      LEAF_WORK_MCP_URL: 'https://test.invalid/pms/mcp/ai-tools',
    },
    getRoleByName,
    requireAuth: auth,
    loginLimiter: auth,
    checkBan: auth,
    isLeafUser: () => true,
    getNativeUserId: () => user.id,
    runAsSystem: async <T>(operation: () => Promise<T>) => await operation(),
    tenantStorage: {
      run: async <T>(_context: TenantContext, operation: () => Promise<T>) => await operation(),
    },
    findNativeUser: async () => null,
    createNativeUser: async () => undefined,
    updateNativeUser: async () => undefined,
    invalidateNativeUser: async () => undefined,
    issueNativeSession: async () => undefined,
    reportFailure: jest.fn(),
  });
  return { runtime, getRoleByName };
}
function chatRequest(text = 'hello'): Request {
  const req = Object.create(express.request) as Request;
  req.user = user;
  req.body = { text };
  req.cookies = { leaf_bridge: 'test-session' };
  return req;
}
function response(): Response {
  const res = Object.create(express.response) as Response;
  res.locals = { leafScope: { type: 'single', groupIds: ['1'] } };
  res.status = jest.fn().mockReturnThis();
  res.json = jest.fn();
  return res;
}

afterEach(async () => {
  for (const [, stop] of shutdown.mock.calls) await stop();
  jest.clearAllMocks();
});

it('denied chat work counts do not call the work business service', async () => {
  const { runtime } = setup({});
  const res = response();
  expect(await runtime.addConversationWorkContext(chatRequest('how many tasks'), res, 'chat')).toBe(
    false,
  );
  expect(res.status).toHaveBeenCalledWith(403);
  const work = jest.mocked(LeafWorkService).mock.results[0].value as LeafWorkService;
  expect(work.capturedTaskCountsByGroup).not.toHaveBeenCalled();
  expect(work.assistantSummary).not.toHaveBeenCalled();
});

it('failed role lookup returns 503 for chat counts and never calls business services', async () => {
  const { runtime } = setup({}, true);
  const res = response();
  expect(await runtime.addConversationWorkContext(chatRequest('tasks'), res, 'chat')).toBe(false);
  expect(res.status).toHaveBeenCalledWith(503);
  const work = jest.mocked(LeafWorkService).mock.results[0].value as LeafWorkService;
  expect(work.capturedTaskCountsByGroup).not.toHaveBeenCalled();
});

it('Work Order-only context requires Work Order READ, not Task READ or Task summary queries', async () => {
  const { runtime } = setup({ LEAF_WORK_ORDERS: bits });
  const res = response();
  expect(
    await runtime.addConversationWorkContext(
      chatRequest('How many work orders are assigned to me?'),
      res,
      'chat',
    ),
  ).toBe(true);
  expect(res.locals.leafWorkContext).toContain('sources ["work_orders"]');
  const work = jest.mocked(LeafWorkService).mock.results[0].value as LeafWorkService;
  expect(work.capturedTaskCountsByGroup).not.toHaveBeenCalled();
  expect(work.assistantSummary).not.toHaveBeenCalled();
});

it('Subtask questions continue to require Task READ', async () => {
  const { runtime } = setup({ LEAF_WORK_ORDERS: bits });
  const res = response();
  expect(
    await runtime.addConversationWorkContext(
      chatRequest('Which subtasks are linked?'),
      res,
      'chat',
    ),
  ).toBe(false);
  expect(res.status).toHaveBeenCalledWith(403);
  const work = jest.mocked(LeafWorkService).mock.results[0].value as LeafWorkService;
  expect(work.capturedTaskCountsByGroup).not.toHaveBeenCalled();
});

it('local SQL requires category READ before accessing Group inventory', async () => {
  const { runtime, getRoleByName } = setup({});
  const res = response();
  await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
  const [query] = createLeafWorkAssistantTools(res.locals.leafWorkToolPort, 200_000);
  const result = JSON.parse(
    await query.invoke({
      groupId: '1',
      sources: ['tasks'],
      sql: 'SELECT * FROM tasks',
    }),
  );
  expect(result).toMatchObject({ success: false, code: 'LEAF_FEATURE_DENIED' });
  const store = jest.mocked(LeafWorkStore).mock.results[0].value as LeafWorkStore;
  expect(store.withAuthorizedGroupRead).not.toHaveBeenCalled();
  expect(getRoleByName).toHaveBeenCalledTimes(1);
});

it('local SQL checks conversation Group before accessing inventory', async () => {
  const { runtime } = setup({ LEAF_TASKS: bits });
  const res = response();
  await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
  const [query] = createLeafWorkAssistantTools(res.locals.leafWorkToolPort, 200_000);
  const result = JSON.parse(
    await query.invoke({
      groupId: '9',
      sources: ['tasks'],
      sql: 'SELECT * FROM tasks',
    }),
  );
  expect(result).toMatchObject({ success: false, code: 'GROUP_NOT_AUTHORIZED' });
  const store = jest.mocked(LeafWorkStore).mock.results[0].value as LeafWorkStore;
  expect(store.withAuthorizedGroupRead).not.toHaveBeenCalled();
});

it('local SQL does not fall back to personal captures when the central read fails', async () => {
  const { runtime } = setup({ LEAF_TASKS: bits });
  const res = response();
  await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
  const [query] = createLeafWorkAssistantTools(res.locals.leafWorkToolPort, 200_000);
  const result = JSON.parse(
    await query.invoke({
      groupId: '1',
      sources: ['tasks'],
      sql: 'SELECT * FROM tasks',
    }),
  );
  expect(result.success).toBe(false);
  const store = jest.mocked(LeafWorkStore).mock.results[0].value as LeafWorkStore;
  expect(store.search).not.toHaveBeenCalled();
});

it('a Work Order-only role cannot query Task or Subtask data', async () => {
  const { runtime } = setup({ LEAF_WORK_ORDERS: bits });
  const res = response();
  await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
  const [query] = createLeafWorkAssistantTools(res.locals.leafWorkToolPort, 200_000);
  const result = JSON.parse(
    await query.invoke({
      groupId: '1',
      sources: ['tasks', 'work_orders'],
      sql: 'SELECT * FROM subtasks',
    }),
  );
  expect(result).toMatchObject({ success: false, code: 'LEAF_FEATURE_DENIED' });
  const store = jest.mocked(LeafWorkStore).mock.results[0].value as LeafWorkStore;
  expect(store.withAuthorizedGroupRead).not.toHaveBeenCalled();
});
it('denied official remote task and work order tools never call the remote business client', async () => {
  const call = jest.spyOn(LeafRemoteClient.prototype, 'call');
  const { runtime } = setup({});
  const res = response();
  await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
  for (const name of ['leaf_pms_get_ai_task_details', 'leaf_pms_get_work_orders']) {
    const remoteTool = res.locals.leafRemoteTools.find(
      (entry: { name: string }) => entry.name === name,
    );
    // Call the server-bound function directly so schema validation cannot mask the gate.
    const result = JSON.parse(await remoteTool.func({ groupId: '1', arguments: {} }));
    expect(result).toMatchObject({ success: false, code: 'LEAF_FEATURE_DENIED' });
  }
  expect(call).not.toHaveBeenCalled();
});

it.each(['leaf_pms_update_ai_task', 'leaf_pms_update_ai_subtask'])(
  '%s retains the explicit write approval gate',
  async (name) => {
    const call = jest.spyOn(LeafRemoteClient.prototype, 'call');
    const { runtime } = setup({ LEAF_TASKS: bits });
    const res = response();
    await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
    const tool = res.locals.leafRemoteTools.find((entry: { name: string }) => entry.name === name);
    const result = JSON.parse(
      await tool.func({
        groupId: '1',
        arguments:
          name === 'leaf_pms_update_ai_task'
            ? { ai_tasks_id: '17', status: 'pending' }
            : { ai_subtasks_id: '21', parent_ai_tasks_id: '17', status: 'pending' },
      }),
    );
    expect(result).toMatchObject({ success: false, code: 'MCP_WRITE_APPROVAL_REQUIRED' });
    expect(call).not.toHaveBeenCalled();
  },
);

it('internal refresh availability does not enable the public push route without a token', async () => {
  const { runtime } = setup({ LEAF_TASKS: bits });
  const app = express();
  app.use(express.json());
  app.use('/push', runtime.workIdPushRouter);
  const result = await request(app)
    .post('/push')
    .send({ new_task_list: [17] });
  expect(result.status).toBe(503);
});

it.each(['leaf_pms_update_ai_task', 'leaf_pms_update_ai_subtask'])(
  '%s denies native UPDATE even when the AI write has approval',
  async (name) => {
    const call = jest.spyOn(LeafRemoteClient.prototype, 'call');
    const { runtime } = setup({ LEAF_TASKS: { ...bits, UPDATE: false } });
    const res = response();
    res.locals.leafRemoteWriteApproval = true;
    await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
    const tool = res.locals.leafRemoteTools.find((entry: { name: string }) => entry.name === name);
    const result = JSON.parse(
      await tool.func({
        groupId: '1',
        arguments:
          name === 'leaf_pms_update_ai_task'
            ? { ai_tasks_id: '17', status: 'pending' }
            : { ai_subtasks_id: '21', parent_ai_tasks_id: '17', status: 'pending' },
      }),
    );
    expect(result).toMatchObject({ success: false, code: 'LEAF_FEATURE_DENIED' });
    expect(call).not.toHaveBeenCalled();
  },
);

it.each(['/work/tasks/1/17', '/work/tasks/1/17/subtasks/21'])(
  'the actual runtime mount denies native UPDATE for PATCH %s',
  async (path) => {
    const call = jest.spyOn(LeafRemoteClient.prototype, 'call');
    const { runtime } = setup({ LEAF_TASKS: { ...bits, UPDATE: false } });
    const child = jest.fn((_req, res) => res.json({ success: true }));
    runtime.router.use(child);
    const app = express();
    app.use(express.json());
    app.use('/leaf', runtime.router);
    const result = await request(app).patch(`/leaf${path}`).send({ status: 'completed' });
    expect(result.status).toBe(403);
    expect(child).not.toHaveBeenCalled();
    expect(call).not.toHaveBeenCalled();
  },
);

it('Notebook save/search tools deny before database services with the request-bound role', async () => {
  const { runtime, getRoleByName } = setup({});
  const res = response();
  await runtime.addConversationWorkContext(chatRequest(), res, 'chat');
  const tools = createNotebookTools(user.id, 'test-chat', getLeafFeatureAuthorizer(res), undefined);
  const saved = JSON.parse(await tools[0].invoke({ title: 'Test', content: 'Do not write' }));
  const found = JSON.parse(await tools[1].invoke({ query: 'Test' }));
  expect(saved).toMatchObject({ success: false, error: 'LEAF_FEATURE_DENIED' });
  expect(found).toMatchObject({ success: false, error: 'LEAF_FEATURE_DENIED' });
  expect(saveNotebookNote).not.toHaveBeenCalled();
  expect(notebookModel).not.toHaveBeenCalled();
  expect(getRoleByName).toHaveBeenCalledTimes(1);
});

it('Notebook tools without a runtime binding fail closed before business services', async () => {
  const tools = createNotebookTools(user.id, 'test-chat', undefined, undefined);
  expect(
    JSON.parse(await tools[0].invoke({ title: 'Test', content: 'No authority' })),
  ).toMatchObject({ success: false, error: 'LEAF_ROLE_LOOKUP_UNAVAILABLE' });
  expect(saveNotebookNote).not.toHaveBeenCalled();
});

it('the actual runtime outer mount denies HTTP features before child handlers', async () => {
  const { runtime } = setup({});
  const business = jest.fn((_req, res) => res.json({ success: true }));
  runtime.router.use(business);
  const app = express();
  app.use('/leaf', runtime.router);
  expect((await request(app).get('/leaf/work/tasks')).status).toBe(403);
  expect((await request(app).get('/leaf/whatsapp/accounts')).status).toBe(403);
  expect(business).not.toHaveBeenCalled();
});

it('WhatsApp transcription denies before owner/opt-in services when READ is disabled', async () => {
  const { runtime } = setup({ LEAF_WHATSAPP: { ...bits, READ: false } });
  await expect(
    runtime.authorizeWhatsAppTranscription(chatRequest(), 'account'),
  ).rejects.toMatchObject({ code: 'LEAF_FEATURE_DENIED', status: 403 });
  const whatsapp = jest.mocked(createWhatsAppRuntime).mock.results[0].value as ReturnType<
    typeof createWhatsAppRuntime
  >;
  expect(whatsapp.assertTranscriptionEnabled).not.toHaveBeenCalled();
});

it('enabled WhatsApp READ still executes the existing transcription owner/opt-in guard', async () => {
  const { runtime } = setup({ LEAF_WHATSAPP: bits });
  const whatsapp = jest.mocked(createWhatsAppRuntime).mock.results[0].value as ReturnType<
    typeof createWhatsAppRuntime
  >;
  jest
    .mocked(whatsapp.assertTranscriptionEnabled)
    .mockRejectedValueOnce(new Error('Opt-in disabled'));
  await expect(runtime.authorizeWhatsAppTranscription(chatRequest(), 'account')).rejects.toThrow(
    'Opt-in disabled',
  );
  expect(whatsapp.assertTranscriptionEnabled).toHaveBeenCalledTimes(1);
});
