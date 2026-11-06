import express from 'express';
import request from 'supertest';
import type { LeafHttpOptions } from '../login/http';
import { FoundationError, type AuthContext } from '../foundation/types';
import { createLeafRouter } from '../login/http';

const owner: AuthContext = {
  tenantId: 'tenant-a',
  riverUserId: 'river-a',
  leafUserId: 'leaf-a',
  sessionId: 'session-a',
};

function fixture(authenticated = true) {
  const search = jest.fn().mockResolvedValue({
    tasks: [{ task_id: 2061, completeness: 'bounded_exact_id' }],
    page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
  });
  const capturedTask = {
    capture_id: 'capture-a',
    group_id: '764',
    task_id: 2061,
    name: 'Captured task',
    task_payload: { ai_tasks_id: 2061, id_group: 764, name: 'Captured task' },
    subtasks: [{ subtask_id: 1, work_order_id: 1142, payload: { action: 'Inspect' } }],
  };
  const getTask = jest.fn().mockResolvedValue(capturedTask);
  const systemTask = jest.fn().mockResolvedValue({
    scope: 'authorized_group_system_captures',
    groupId: '764',
    taskId: 2061,
    sourceCompleteness: 'complete',
    sourceReadAt: '2026-10-01T00:00:00Z',
    sourcePayload: {
      ai_tasks: { ai_tasks_id: 2061, id_group: 764, name: 'Shared task' },
      ai_subtasks: [],
    },
  });
  const systemTasks = jest.fn().mockResolvedValue({
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'complete',
    tasks: [],
    page: { unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: false },
  });
  const systemTasksForWorkOrder = jest.fn().mockResolvedValue({
    scope: 'authorized_group_system_captures',
    sourceCompleteness: 'complete',
    groupId: '764',
    workOrderId: 1142,
    tasks: [],
    page: { unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: false },
  });
  const conversationsForTask = jest.fn().mockResolvedValue({
    page: { unit: 'conversations', limit: 25, offset: 0, total: 1, hasMore: false },
    conversations: [
      {
        conversation_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
        linked_at: '2026-10-01T12:34:56.000Z',
      },
    ],
  });
  const capturedWorkOrder = {
    capture_id: 'work-order-capture-a',
    group_id: '764',
    work_order_id: 1142,
    source_identity: 'test-source-identity',
    source_tool: 'test-work-order-tool',
    source_payload: { title: 'Repair valve', status: 'Open' },
    source_payload_hash: 'test-payload-hash',
    source_read_at: '2026-10-01T00:00:00.000Z',
    captured_at: '2026-10-01T00:00:01.000Z',
    subtask_references_page: { limit: 25, offset: 0, total: 1, hasMore: false },
    subtask_references: [
      {
        task_capture_id: 'capture-a',
        task_id: 2061,
        task_source_read_at: '2026-10-01T00:00:00.000Z',
        task_payload: { name: 'Captured task' },
        task_source_payload: { task: { name: 'Captured task' } },
        subtask_id: 1,
        subtask_payload: { action: 'Inspect' },
      },
    ],
  };
  const getWorkOrder = jest.fn().mockResolvedValue(capturedWorkOrder);
  const workOrderReferences = jest.fn().mockResolvedValue({
    tasks: [capturedTask],
    page: { limit: 25, offset: 0, total: 1, hasMore: false },
  });
  const recentAttempts = jest.fn().mockResolvedValue([]);
  const groupSyncRunHistory = jest.fn().mockResolvedValue({
    runs: [],
    page: { limit: 25, offset: 0, total: 0, hasMore: false },
  });
  const relatedForConversation = jest
    .fn()
    .mockResolvedValue([{ task_id: 2061, group_id: '764', completeness: 'bounded_exact_id' }]);
  const linkConversationTask = jest.fn().mockResolvedValue(undefined);
  const unlinkConversationTask = jest.fn().mockResolvedValue(undefined);
  const captureExactIds = jest
    .fn()
    .mockResolvedValue({ completeness: 'bounded_exact_ids', results: [] });
  const startGroupSync = jest.fn().mockResolvedValue({
    runId: 'db26048c-f4c4-4b6b-9470-e78aa6f91345',
    status: 'running',
    completion: Promise.resolve({ status: 'completed' }),
  });
  const syncCapturedWorkOrders = jest.fn().mockResolvedValue({
    status: 'completed',
    scope: 'captured_references_only',
    referenced: 3,
    captured: 3,
    failed: 0,
    completeness: 'full',
  });
  const reportFailure = jest.fn();
  const conversations = {
    get: jest.fn().mockResolvedValue({
      type: 'single',
      groupIds: ['764'],
      state: 'READY',
      updatedAt: '2026-09-30T00:00:00.000Z',
    }),
  };
  const getOwnedConversation = jest.fn().mockResolvedValue(true);
  const bridge = {
    context: jest.fn().mockResolvedValue(owner),
    login: jest.fn().mockResolvedValue({
      sessionId: 'leaf-session-a',
      riverUserId: owner.riverUserId,
      expiresAt: new Date('2027-01-01T00:00:00.000Z'),
    }),
    logout: jest.fn().mockResolvedValue(undefined),
  };
  const issueNativeSession = jest.fn(async (_req: express.Request, res: express.Response) =>
    res.json({ success: true }),
  );
  const options = {
    ready: Promise.resolve(),
    loginReady: Promise.resolve(),
    publicOrigin: 'http://127.0.0.1',
    secureCookies: false,
    requireAuth: (_req: express.Request, res: express.Response, next: express.NextFunction) => {
      if (!authenticated) {
        res.sendStatus(401);
        return;
      }
      next();
    },
    loginLimiter: (_req: express.Request, _res: express.Response, next: express.NextFunction) =>
      next(),
    checkBan: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    getNativeUserId: () => 'river-a',
    issueNativeSession,
    getOwnedConversation,
    reportFailure,
    bridge,
    conversations,
    workStore: {
      search,
      getTask,
      conversationsForTask,
      getWorkOrder,
      workOrderReferences,
      recentAttempts,
      groupSyncRunHistory,
      relatedForConversation,
      linkConversationTask,
      unlinkConversationTask,
    },
    work: {
      captureExactIds,
      startGroupSync,
      syncCapturedWorkOrders,
      systemTask,
      systemTasks,
      systemTasksForWorkOrder,
    },
  } as unknown as LeafHttpOptions;
  const app = express();
  app.use(express.json());
  app.use('/api/auth/leaf', createLeafRouter(options));
  return {
    app,
    search,
    getTask,
    systemTask,
    systemTasks,
    systemTasksForWorkOrder,
    conversationsForTask,
    getWorkOrder,
    capturedWorkOrder,
    workOrderReferences,
    capturedTask,
    recentAttempts,
    groupSyncRunHistory,
    relatedForConversation,
    linkConversationTask,
    unlinkConversationTask,
    conversations,
    getOwnedConversation,
    bridge,
    issueNativeSession,
    reportFailure,
    captureExactIds,
    startGroupSync,
    syncCapturedWorkOrders,
  };
}

describe('authenticated bounded work HTTP routes', () => {
  test('reads exact shared Task relationships for one authorized Group Work Order', async () => {
    const { app, systemTasksForWorkOrder } = fixture();
    const response = await request(app).get(
      '/api/auth/leaf/work/system/orders/764/1142/tasks?limit=10&offset=20',
    );
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      scope: 'authorized_group_system_captures',
      groupId: '764',
      workOrderId: 1142,
      sourceCompleteness: 'complete',
      page: { unit: 'tasks', limit: 25, offset: 0 },
    });
    expect(systemTasksForWorkOrder).toHaveBeenCalledWith(owner, '764', 1142, {
      limit: 10,
      offset: 20,
    });
    expect(
      (await request(app).get('/api/auth/leaf/work/system/orders/0764/1142/tasks')).status,
    ).toBe(400);
    expect(
      (await request(app).get('/api/auth/leaf/work/system/orders/764/1142/tasks?limit=26')).status,
    ).toBe(400);
  });

  test('reads paged Group Tasks using the shared snapshot route and query filters', async () => {
    const { app, systemTasks } = fixture();
    systemTasks.mockResolvedValueOnce({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'complete',
      tasks: [],
      page: { unit: 'tasks', limit: 20, offset: 50, total: 50, hasMore: false },
    });
    const response = await request(app).get(
      '/api/auth/leaf/work/system/tasks/764?query=leak&status=pending&limit=20&offset=50',
    );
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'complete',
      page: { unit: 'tasks', limit: 20, offset: 50 },
    });
    expect(systemTasks).toHaveBeenCalledWith(owner, '764', {
      assignment: 'mine',
      limit: 20,
      offset: 50,
      query: 'leak',
      status: 'pending',
    });
  });
  test('rejects invalid group and oversized list filters before querying shared Tasks', async () => {
    const { app, systemTasks } = fixture();
    expect((await request(app).get('/api/auth/leaf/work/system/tasks/0764')).status).toBe(400);
    expect(
      (await request(app).get(`/api/auth/leaf/work/system/tasks/764?query=${'x'.repeat(201)}`))
        .status,
    ).toBe(400);
    expect(systemTasks).not.toHaveBeenCalled();
  });
  test('reads the explicit system snapshot without using an account capture', async () => {
    const { app, systemTask, getTask } = fixture();
    const response = await request(app).get('/api/auth/leaf/work/system/tasks/764/2061');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      scope: 'authorized_group_system_captures',
      taskId: 2061,
    });
    expect(systemTask).toHaveBeenCalledWith(owner, '764', 2061);
    expect(getTask).not.toHaveBeenCalled();
  });
  test('distinguishes absent system records from failed or forbidden reads', async () => {
    const { app, systemTask } = fixture();
    systemTask.mockResolvedValueOnce(null);
    expect((await request(app).get('/api/auth/leaf/work/system/tasks/764/2061')).text).toBe('null');
    systemTask.mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'));
    const denied = await request(app).get('/api/auth/leaf/work/system/tasks/765/2061');
    expect(denied.status).toBe(400);
    expect(denied.body.error_code).toBe('PERMISSION_DENIED');
    systemTask.mockRejectedValueOnce(new Error('secret database diagnostic'));
    const failed = await request(app).get('/api/auth/leaf/work/system/tasks/764/2061');
    expect(failed.status).toBeGreaterThanOrEqual(500);
    expect(failed.text).not.toContain('secret database diagnostic');
  });
  test('requires authentication and canonical system target IDs', async () => {
    const unauthorized = fixture(false);
    expect(
      (await request(unauthorized.app).get('/api/auth/leaf/work/system/tasks/764/2061')).status,
    ).toBe(401);
    expect(unauthorized.systemTask).not.toHaveBeenCalled();
    const { app, systemTask } = fixture();
    expect((await request(app).get('/api/auth/leaf/work/system/tasks/0764/2061')).status).toBe(400);
    expect(systemTask).not.toHaveBeenCalled();
  });
  test("backfills only the authenticated Group's captured Work Order references", async () => {
    const { app, syncCapturedWorkOrders } = fixture();
    const response = await request(app)
      .post('/api/auth/leaf/work/sync/captured-orders')
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: '764' });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ referenced: 3, captured: 3, completeness: 'full' });
    expect(syncCapturedWorkOrders).toHaveBeenCalledWith(owner, '764');
  });

  test('returns an upstream failure when every captured Work Order read fails', async () => {
    const { app, syncCapturedWorkOrders } = fixture();
    syncCapturedWorkOrders.mockResolvedValueOnce({
      status: 'failed',
      scope: 'captured_references_only',
      referenced: 3,
      captured: 0,
      failed: 3,
      completeness: 'none',
    });
    const response = await request(app)
      .post('/api/auth/leaf/work/sync/captured-orders')
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: '764' });
    expect(response.status).toBe(502);
    expect(response.body).toMatchObject({ status: 'failed', captured: 0, failed: 3 });
  });

  test('starts only the explicitly requested Group sync using the authenticated identity', async () => {
    const { app, startGroupSync } = fixture();
    const response = await request(app)
      .post('/api/auth/leaf/work/sync')
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: '764' });
    expect(response.status).toBe(202);
    expect(response.body).toEqual({
      runId: 'db26048c-f4c4-4b6b-9470-e78aa6f91345',
      status: 'running',
    });
    expect(startGroupSync).toHaveBeenCalledWith(owner, '764');
  });

  test('rejects an invalid Group sync request before calling the service', async () => {
    const { app, startGroupSync } = fixture();
    const response = await request(app)
      .post('/api/auth/leaf/work/sync')
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: 'all' });
    expect(response.status).toBe(400);
    expect(startGroupSync).not.toHaveBeenCalled();
  });

  test('sets the LEAF bridge cookie only after native login succeeds', async () => {
    const { app, bridge, issueNativeSession } = fixture();
    const response = await request(app)
      .post('/api/auth/leaf/login')
      .set('Origin', 'http://127.0.0.1')
      .send({ email: 'person@example.com', password: 'synthetic-test-only' });

    expect(response.status).toBe(200);
    expect(`${response.headers['set-cookie']}`).toContain('leaf_bridge=leaf-session-a;');
    expect(response.body).toEqual({ success: true });
    expect(issueNativeSession).toHaveBeenCalledTimes(1);
    expect(bridge.logout).not.toHaveBeenCalled();
  });

  test('returns only the exact captured Work Order snapshot and linked Subtask references', async () => {
    const { app, getWorkOrder, capturedWorkOrder } = fixture();
    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      availability: 'captured_snapshot',
      groupId: '764',
      workOrderId: 1142,
      snapshot: capturedWorkOrder,
    });
    expect(getWorkOrder).toHaveBeenCalledWith(owner, '764', 1142, { limit: 25, offset: 0 });
  });

  test('accepts store-maximum payload depth through both complete Work Order wrappers', async () => {
    const { app, getWorkOrder, workOrderReferences, capturedWorkOrder, capturedTask } = fixture();
    let nested: unknown = 'leaf';
    for (let depth = 0; depth < 62; depth += 1) nested = { child: nested };

    const snapshot = { ...capturedWorkOrder, source_payload: { nested } };
    getWorkOrder.mockResolvedValue(snapshot);
    const snapshotResponse = await request(app).get('/api/auth/leaf/work/orders/764/1142');
    expect(snapshotResponse.status).toBe(200);

    const task = {
      ...capturedTask,
      task_payload: { ...capturedTask.task_payload, nested },
      subtasks: [
        {
          ...capturedTask.subtasks[0],
          payload: { ...capturedTask.subtasks[0]?.payload, nested },
        },
      ],
    };
    workOrderReferences.mockResolvedValue({
      tasks: [task],
      page: { limit: 25, offset: 0, total: 1, hasMore: false },
    });
    const referencesResponse = await request(app).get(
      '/api/auth/leaf/work/orders/764/1142/references',
    );
    expect(referencesResponse.status).toBe(200);
  });

  test('accepts an exact 8 MiB complete UTF-8 Work Order body with multibyte content', async () => {
    const { app, getWorkOrder, capturedWorkOrder } = fixture();
    const snapshot = { ...capturedWorkOrder, source_payload: { note: '' } };
    const responseBody = {
      availability: 'captured_snapshot',
      groupId: '764',
      workOrderId: 1142,
      snapshot,
    };
    const contentBytes = 8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(responseBody), 'utf8');
    snapshot.source_payload.note = `${'é'.repeat(Math.floor(contentBytes / 2))}${
      contentBytes % 2 === 1 ? 'x' : ''
    }`;
    expect(Buffer.byteLength(JSON.stringify(responseBody), 'utf8')).toBe(8 * 1024 * 1024);
    getWorkOrder.mockResolvedValue(snapshot);

    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');

    expect(response.status).toBe(200);
    expect(Buffer.byteLength(response.text, 'utf8')).toBe(8 * 1024 * 1024);
    expect(response.text).toContain('é');
  });

  test('fails closed when a Work Order response cannot be serialized', async () => {
    const { app, getWorkOrder, reportFailure } = fixture();
    const circularSnapshot: Record<string, unknown> = {
      group_id: '764',
      work_order_id: 1142,
    };
    circularSnapshot.circular = circularSnapshot;
    getWorkOrder.mockResolvedValue(circularSnapshot);
    const diagnostic = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    try {
      const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');

      expect(response.status).toBe(500);
      expect(response.body).toEqual({
        success: false,
        error_code: 'LEAF_INTEGRATION_FAILED',
        write_allowed: false,
      });
      expect(reportFailure).toHaveBeenCalledWith('LEAF_INTEGRATION_FAILED');
    } finally {
      diagnostic.mockRestore();
    }
  });

  test('rejects the complete Work Order HTTP body when it is one byte over 8 MiB', async () => {
    const { app, getWorkOrder, capturedWorkOrder } = fixture();
    const snapshot = { ...capturedWorkOrder, source_payload: { note: '' } };
    const responseBody = {
      availability: 'captured_snapshot',
      groupId: '764',
      workOrderId: 1142,
      snapshot,
    };
    snapshot.source_payload.note = 'x'.repeat(
      8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(responseBody), 'utf8') + 1,
    );
    expect(Buffer.byteLength(JSON.stringify(responseBody), 'utf8')).toBe(8 * 1024 * 1024 + 1);
    getWorkOrder.mockResolvedValue(snapshot);

    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WORK_RESPONSE_TOO_LARGE',
      write_allowed: false,
    });
    expect(Buffer.byteLength(response.text, 'utf8')).toBeLessThan(1024);
  });

  test('represents an authorized missing snapshot as reference-only, not as a database failure', async () => {
    const { app, getWorkOrder } = fixture();
    getWorkOrder.mockResolvedValue(null);
    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      availability: 'reference_only',
      groupId: '764',
      workOrderId: 1142,
      snapshot: null,
    });
    expect(getWorkOrder).toHaveBeenCalledWith(owner, '764', 1142, { limit: 25, offset: 0 });
  });

  test('rejects unauthenticated exact Work Order reads before store access', async () => {
    const { app, getWorkOrder } = fixture(false);
    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');
    expect(response.status).toBe(401);
    expect(getWorkOrder).not.toHaveBeenCalled();
  });

  test('rejects canonical ID violations before looking up an exact Work Order', async () => {
    const { app, getWorkOrder } = fixture();
    for (const path of [
      '/api/auth/leaf/work/orders/0764/1142',
      '/api/auth/leaf/work/orders/764/01',
      '/api/auth/leaf/work/orders/764/1.5',
      '/api/auth/leaf/work/orders/764/1e2',
      '/api/auth/leaf/work/orders/764/9007199254740992',
    ]) {
      const response = await request(app).get(path);
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe('INVALID_WORK_ID');
    }
    expect(getWorkOrder).not.toHaveBeenCalled();
  });

  test('keeps revoked Group scope distinguishable from an absent Work Order snapshot', async () => {
    const { app, getWorkOrder } = fixture();
    getWorkOrder.mockRejectedValue(new FoundationError('LEAF_AUTHORIZATION_FAILED'));
    const response = await request(app).get('/api/auth/leaf/work/orders/765/1142');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'LEAF_AUTHORIZATION_FAILED',
      write_allowed: false,
    });
  });

  test('reports a Work Order database failure as an error instead of reference-only success', async () => {
    const { app, getWorkOrder } = fixture();
    getWorkOrder.mockRejectedValue(new Error('database unavailable'));
    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142');
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'LEAF_INTEGRATION_FAILED',
      write_allowed: false,
    });
  });

  test('reads only captured references for the exact Work Order ID and Group', async () => {
    const { app, workOrderReferences } = fixture();
    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142/references');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      completeness: 'bounded_captured_references',
      linkedContent: { workOrders: 'references_only' },
      groupId: '764',
      workOrderId: 1142,
      tasks: [{ task_id: 2061 }],
    });
    expect(workOrderReferences).toHaveBeenCalledWith(owner, '764', 1142, {
      limit: 25,
      offset: 0,
    });
  });

  test('accepts an exact 8 MiB complete Work Order references body with multibyte content', async () => {
    const { app, workOrderReferences, capturedTask } = fixture();
    const tasks = [{ ...capturedTask, source_payload: { note: '' } }];
    const page = { limit: 25, offset: 0, total: 1, hasMore: false };
    const responseBody = {
      completeness: 'bounded_captured_references',
      linkedContent: { workOrders: 'references_only', houses: 'id_only', complaints: 'id_only' },
      groupId: '764',
      workOrderId: 1142,
      tasks,
      page,
    };
    const contentBytes = 8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(responseBody), 'utf8');
    tasks[0].source_payload.note = `${'é'.repeat(Math.floor(contentBytes / 2))}${
      contentBytes % 2 === 1 ? 'x' : ''
    }`;
    expect(Buffer.byteLength(JSON.stringify(responseBody), 'utf8')).toBe(8 * 1024 * 1024);
    workOrderReferences.mockResolvedValue({ tasks, page });

    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142/references');

    expect(response.status).toBe(200);
    expect(Buffer.byteLength(response.text, 'utf8')).toBe(8 * 1024 * 1024);
    expect(response.text).toContain('é');
  });

  test('rejects the complete Work Order references HTTP body when it is one byte over 8 MiB', async () => {
    const { app, workOrderReferences, capturedTask } = fixture();
    const tasks = [{ ...capturedTask, source_payload: { note: '' } }];
    const page = { limit: 25, offset: 0, total: 1, hasMore: false };
    const responseBody = {
      completeness: 'bounded_captured_references',
      linkedContent: { workOrders: 'references_only', houses: 'id_only', complaints: 'id_only' },
      groupId: '764',
      workOrderId: 1142,
      tasks,
      page,
    };
    tasks[0].source_payload.note = 'x'.repeat(
      8 * 1024 * 1024 - Buffer.byteLength(JSON.stringify(responseBody), 'utf8') + 1,
    );
    expect(Buffer.byteLength(JSON.stringify(responseBody), 'utf8')).toBe(8 * 1024 * 1024 + 1);
    workOrderReferences.mockResolvedValue({ tasks, page });

    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142/references');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WORK_RESPONSE_TOO_LARGE',
      write_allowed: false,
    });
    expect(Buffer.byteLength(response.text, 'utf8')).toBeLessThan(1024);
  });

  test('passes validated Work Order page bounds and rejects malformed page queries', async () => {
    const { app, getWorkOrder, workOrderReferences } = fixture();
    const snapshot = await request(app).get(
      '/api/auth/leaf/work/orders/764/1142?limit=10&offset=20',
    );
    expect(snapshot.status).toBe(200);
    expect(getWorkOrder).toHaveBeenCalledWith(owner, '764', 1142, { limit: 10, offset: 20 });
    const references = await request(app).get(
      '/api/auth/leaf/work/orders/764/1142/references?limit=10&offset=20',
    );
    expect(references.status).toBe(200);
    expect(workOrderReferences).toHaveBeenCalledWith(owner, '764', 1142, {
      limit: 10,
      offset: 20,
    });
    for (const query of ['?limit=0', '?limit=51', '?offset=-1', '?offset=1.5', '?offset=1000001']) {
      const invalid = await request(app).get(`/api/auth/leaf/work/orders/764/1142${query}`);
      expect(invalid.status).toBe(400);
      expect(invalid.body.error_code).toBe('INVALID_WORK_SEARCH');
    }
  });

  test('rejects invalid Group and Work Order reference IDs before store access', async () => {
    const { app, workOrderReferences } = fixture();
    for (const path of [
      '/api/auth/leaf/work/orders/0764/1142/references',
      '/api/auth/leaf/work/orders/764/0/references',
      '/api/auth/leaf/work/orders/764/1.5/references',
    ]) {
      const response = await request(app).get(path);
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe('INVALID_WORK_ID');
    }
    expect(workOrderReferences).not.toHaveBeenCalled();
  });

  test('rejects unauthenticated Work Order reference reads before store access', async () => {
    const { app, workOrderReferences } = fixture(false);
    const response = await request(app).get('/api/auth/leaf/work/orders/764/1142/references');
    expect(response.status).toBe(401);
    expect(workOrderReferences).not.toHaveBeenCalled();
  });

  test('reads only the requested account Group through the work store', async () => {
    const { app, search } = fixture();
    search.mockResolvedValueOnce({
      tasks: [{ task_id: 2061, completeness: 'bounded_exact_id' }],
      page: { unit: 'tasks', limit: 25, offset: 1, total: 26, hasMore: false },
    });
    const response = await request(app).get(
      '/api/auth/leaf/work/tasks?groupId=764&query=1142&offset=1',
    );
    expect(response.status).toBe(200);
    expect(response.body.completeness).toBe('bounded_captured_tasks');
    expect(response.body.page).toEqual({
      unit: 'tasks',
      limit: 25,
      offset: 1,
      total: 26,
      hasMore: false,
    });
    expect(response.body.tasks).toHaveLength(1);
    expect(search).toHaveBeenCalledWith(owner, {
      groupId: '764',
      query: '1142',
      status: undefined,
      limit: undefined,
      offset: 1,
    });
  });

  test('reads paginated Group sync history only through the authorized work store', async () => {
    const { app, groupSyncRunHistory } = fixture();
    groupSyncRunHistory.mockResolvedValueOnce({
      runs: [],
      page: { limit: 10, offset: 20, total: 30, hasMore: false },
    });

    const response = await request(app).get(
      '/api/auth/leaf/work/sync/runs?groupId=764&limit=10&offset=20',
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      completeness: 'bounded_sync_run_history',
      runs: [],
      page: { limit: 10, offset: 20, total: 30, hasMore: false },
    });
    expect(groupSyncRunHistory).toHaveBeenCalledWith(owner, '764', { limit: 10, offset: 20 });
  });

  test('clears the LEAF cookie when native login returns an error without throwing', async () => {
    const { app, bridge, issueNativeSession, reportFailure } = fixture();
    issueNativeSession.mockImplementationOnce(
      async (_req: express.Request, res: express.Response) =>
        res.status(500).json({ error: 'NATIVE_LOGIN_FAILED' }),
    );

    const response = await request(app)
      .post('/api/auth/leaf/login')
      .set('Origin', 'http://127.0.0.1')
      .send({ email: 'person@example.com', password: 'synthetic-test-only' });

    expect(response.status).toBe(500);
    expect(`${response.headers['set-cookie']}`).toContain('leaf_bridge=;');
    expect(bridge.logout).toHaveBeenCalled();
    expect(reportFailure).toHaveBeenCalledWith('NATIVE_LOGIN_FAILED');
  });

  test('bounds serialized Task search responses instead of sending oversized source payloads', async () => {
    const { app, search } = fixture();
    search.mockResolvedValueOnce({
      tasks: [
        {
          task_id: 2061,
          task_payload: { source_content: 'x'.repeat(8 * 1024 * 1024 + 1) },
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    });

    const response = await request(app).get('/api/auth/leaf/work/tasks?groupId=764');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WORK_RESPONSE_TOO_LARGE',
      write_allowed: false,
    });
  });

  test('returns exact captured work as one direct normalized Task object', async () => {
    const { app, getTask, capturedTask } = fixture();
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061');
    expect(response.status).toBe(200);
    expect(response.body).toEqual(capturedTask);
    expect(response.body.task).toBeUndefined();
    expect(getTask).toHaveBeenCalledWith(owner, '764', 2061);
  });

  test('bounds serialized exact Task responses instead of sending oversized payloads', async () => {
    const { app, getTask } = fixture();
    getTask.mockResolvedValueOnce({
      task_id: 2061,
      task_payload: { source_content: 'x'.repeat(8 * 1024 * 1024 + 1) },
    });

    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061');

    expect(response.status).toBe(500);
    expect(response.body).toEqual({
      success: false,
      error_code: 'WORK_RESPONSE_TOO_LARGE',
      write_allowed: false,
    });
  });

  test('returns HTTP 200 with direct null when no exact capture exists', async () => {
    const { app, getTask } = fixture();
    getTask.mockResolvedValue(null);
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/9999');
    expect(response.status).toBe(200);
    expect(response.text).toBe('null');
    expect(getTask).toHaveBeenCalledWith(owner, '764', 9999);
  });

  test('returns chats linked to the exact Task with validated pagination', async () => {
    const { app, conversationsForTask, getOwnedConversation, conversations } = fixture();
    conversationsForTask.mockResolvedValue({
      page: { unit: 'conversations', limit: 10, offset: 20, total: 21, hasMore: false },
      conversations: [
        {
          conversation_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
          linked_at: '2026-10-01T12:34:56.000Z',
        },
      ],
    });
    const response = await request(app).get(
      '/api/auth/leaf/work/tasks/764/2061/conversations?limit=10&offset=20',
    );
    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 10,
        offset: 20,
        candidateTotal: 21,
        hasMore: false,
      },
      conversations: [
        {
          conversation_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
          linked_at: '2026-10-01T12:34:56.000Z',
        },
      ],
    });
    expect(conversationsForTask).toHaveBeenCalledWith(owner, '764', 2061, {
      limit: 10,
      offset: 20,
    });
    expect(getOwnedConversation).toHaveBeenCalledWith(
      owner.riverUserId,
      'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
    );
    expect(conversations.get).toHaveBeenCalledWith(owner, 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c');
  });

  test('omits a candidate when the authenticated RiverChat user no longer owns its chat', async () => {
    const { app, conversationsForTask, getOwnedConversation, conversations } = fixture();
    conversationsForTask.mockResolvedValue({
      page: { unit: 'conversations', limit: 25, offset: 25, total: 60, hasMore: true },
      conversations: [
        {
          conversation_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
          linked_at: '2026-10-01T12:34:56.000Z',
        },
      ],
    });
    getOwnedConversation.mockResolvedValue(false);
    const response = await request(app).get(
      '/api/auth/leaf/work/tasks/764/2061/conversations?offset=25',
    );

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      groupId: '764',
      taskId: 2061,
      page: {
        unit: 'conversation_candidates',
        limit: 25,
        offset: 25,
        candidateTotal: 60,
        hasMore: true,
      },
      conversations: [],
    });
    expect(getOwnedConversation).toHaveBeenCalledWith(
      owner.riverUserId,
      'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
    );
    expect(conversations.get).not.toHaveBeenCalled();
    expect(response.text).not.toContain('b8c65b44-0a80-4a6b-9a60-2f31c4751b0c');
    expect(conversationsForTask).toHaveBeenCalledWith(owner, '764', 2061, {
      limit: 25,
      offset: 25,
    });
  });

  test('omits a candidate whose current room is stale or otherwise not ready', async () => {
    const { app, conversations, getOwnedConversation } = fixture();
    conversations.get.mockResolvedValue({
      type: 'single',
      groupIds: ['764'],
      state: 'STALE',
      updatedAt: '2026-09-30T00:00:00.000Z',
    });
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');

    expect(response.status).toBe(200);
    expect(response.body.conversations).toEqual([]);
    expect(response.body.page).toMatchObject({
      unit: 'conversation_candidates',
      candidateTotal: 1,
      hasMore: false,
    });
    expect(getOwnedConversation).toHaveBeenCalledTimes(1);
    expect(conversations.get).toHaveBeenCalledWith(owner, 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c');
  });

  test('omits a ready chat room that no longer includes the requested Group', async () => {
    const { app, conversations } = fixture();
    conversations.get.mockResolvedValue({
      type: 'single',
      groupIds: ['765'],
      state: 'READY',
      updatedAt: '2026-09-30T00:00:00.000Z',
    });
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');

    expect(response.status).toBe(200);
    expect(response.body.conversations).toEqual([]);
    expect(conversations.get).toHaveBeenCalledTimes(1);
  });

  test('omits missing or expected unusable room scopes without hiding unexpected failures', async () => {
    const { app, conversations } = fixture();
    conversations.get.mockResolvedValue(null);
    const missing = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');
    expect(missing.status).toBe(200);
    expect(missing.body.conversations).toEqual([]);

    conversations.get.mockRejectedValue(new FoundationError('CONVERSATION_SCOPE_NOT_USABLE'));
    const unusable = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');
    expect(unusable.status).toBe(200);
    expect(unusable.body.conversations).toEqual([]);
  });

  test.each(['ownership', 'room'])(
    'fails closed when %s validation raises an unexpected error',
    async (validation) => {
      const { app, conversations, getOwnedConversation } = fixture();
      if (validation === 'ownership')
        getOwnedConversation.mockRejectedValue(new Error('ownership store unavailable'));
      else conversations.get.mockRejectedValue(new Error('room store unavailable'));

      const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');

      expect(response.status).toBe(500);
      expect(response.body).toMatchObject({
        success: false,
        error_code: 'LEAF_INTEGRATION_FAILED',
        write_allowed: false,
      });
      expect(response.body.conversations).toBeUndefined();
      expect(response.text).not.toContain('b8c65b44-0a80-4a6b-9a60-2f31c4751b0c');
    },
  );

  test('does not expose an invalid conversation ID from a candidate record', async () => {
    const { app, conversationsForTask, getOwnedConversation } = fixture();
    conversationsForTask.mockResolvedValue({
      page: { unit: 'conversations', limit: 25, offset: 0, total: 1, hasMore: false },
      conversations: [{ conversation_id: 'not-a-uuid', linked_at: '2026-10-01T00:00:00.000Z' }],
    });
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');

    expect(response.status).toBe(400);
    expect(response.body.error_code).toBe('INVALID_CONVERSATION_ID');
    expect(response.text).not.toContain('not-a-uuid');
    expect(getOwnedConversation).not.toHaveBeenCalled();
  });

  test('rejects invalid Task IDs and pagination before reverse-link lookup', async () => {
    const { app, conversationsForTask } = fixture();
    for (const path of [
      '/api/auth/leaf/work/tasks/0764/2061/conversations',
      '/api/auth/leaf/work/tasks/764/1.5/conversations',
      '/api/auth/leaf/work/tasks/764/2061/conversations?limit=0',
      '/api/auth/leaf/work/tasks/764/2061/conversations?limit=51',
      '/api/auth/leaf/work/tasks/764/2061/conversations?offset=1000001',
    ]) {
      const response = await request(app).get(path);
      expect(response.status).toBe(400);
      expect(response.body.error_code).toMatch(/^INVALID_WORK_(ID|SEARCH)$/);
    }
    expect(conversationsForTask).not.toHaveBeenCalled();
  });

  test('rejects unauthenticated reverse-link lookup before store access', async () => {
    const { app, conversationsForTask } = fixture(false);
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');
    expect(response.status).toBe(401);
    expect(conversationsForTask).not.toHaveBeenCalled();
  });

  test('returns authorization failures instead of an empty chat list', async () => {
    const { app, conversationsForTask } = fixture();
    conversationsForTask.mockRejectedValue(new FoundationError('LEAF_AUTHORIZATION_FAILED'));
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061/conversations');
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'LEAF_AUTHORIZATION_FAILED',
      write_allowed: false,
    });
  });

  test('rejects unauthenticated exact Task reads before store access', async () => {
    const { app, getTask } = fixture(false);
    const response = await request(app).get('/api/auth/leaf/work/tasks/764/2061');
    expect(response.status).toBe(401);
    expect(getTask).not.toHaveBeenCalled();
  });

  test('rejects non-canonical or unsafe Group and Task path IDs before store access', async () => {
    const { app, getTask } = fixture();
    for (const path of [
      '/api/auth/leaf/work/tasks/0764/2061',
      '/api/auth/leaf/work/tasks/764/1.5',
      '/api/auth/leaf/work/tasks/764/1e2',
      '/api/auth/leaf/work/tasks/764/9007199254740992',
    ]) {
      const response = await request(app).get(path);
      expect(response.status).toBe(400);
      expect(response.body.error_code).toBe('INVALID_WORK_ID');
    }
    expect(getTask).not.toHaveBeenCalled();
  });

  test('keeps authorization and freshness errors as errors instead of returning null', async () => {
    const { app, getTask } = fixture();
    getTask.mockRejectedValue(new FoundationError('WORK_SCOPE_CHANGED'));
    const response = await request(app).get('/api/auth/leaf/work/tasks/765/2061');
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({
      success: false,
      error_code: 'WORK_SCOPE_CHANGED',
      write_allowed: false,
    });
  });

  test('reads only work linked to the saved conversation and its bound Group scope', async () => {
    const { app, conversations, relatedForConversation } = fixture();
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    const response = await request(app).get(
      `/api/auth/leaf/work/conversations/${conversationId}/related`,
    );
    expect(response.status).toBe(200);
    expect(response.body.tasks).toEqual([
      { task_id: 2061, group_id: '764', completeness: 'bounded_exact_id' },
    ]);
    expect(conversations.get).toHaveBeenCalledWith(owner, conversationId);
    expect(relatedForConversation).toHaveBeenCalledWith(owner, conversationId, ['764']);
  });

  test('links an exact captured Task only when its Group belongs to the saved chat scope', async () => {
    const { app, linkConversationTask } = fixture();
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    const response = await request(app)
      .post(`/api/auth/leaf/work/conversations/${conversationId}/links`)
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: '764', taskId: 2061 });
    expect(response.status).toBe(201);
    expect(linkConversationTask).toHaveBeenCalledWith(owner, conversationId, '764', 2061);

    const denied = await request(app)
      .post(`/api/auth/leaf/work/conversations/${conversationId}/links`)
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: '765', taskId: 2061 });
    expect(denied.status).toBe(400);
    expect(denied.body.error_code).toBe('WORK_LINK_GROUP_OUTSIDE_CONVERSATION');
    expect(linkConversationTask).toHaveBeenCalledTimes(1);
  });

  test('blocks relationship reads when a conversation has no verified bound room', async () => {
    const { app, conversations, relatedForConversation } = fixture();
    conversations.get.mockResolvedValue(null);
    const response = await request(app).get(
      '/api/auth/leaf/work/conversations/b8c65b44-0a80-4a6b-9a60-2f31c4751b0c/related',
    );
    expect(response.status).toBe(400);
    expect(response.body.error_code).toBe('CONVERSATION_SCOPE_REQUIRED');
    expect(relatedForConversation).not.toHaveBeenCalled();
  });

  test('blocks relationship reads for a stale or revoked conversation room', async () => {
    const { app, conversations, relatedForConversation } = fixture();
    conversations.get.mockResolvedValue({
      type: 'single',
      groupIds: ['764'],
      state: 'REVOKED',
      updatedAt: '2026-09-30T00:00:00.000Z',
    });
    const response = await request(app).get(
      '/api/auth/leaf/work/conversations/b8c65b44-0a80-4a6b-9a60-2f31c4751b0c/related',
    );
    expect(response.status).toBe(400);
    expect(response.body.error_code).toBe('CONVERSATION_SCOPE_NOT_USABLE');
    expect(relatedForConversation).not.toHaveBeenCalled();
  });

  test('blocks links and reads if the native RiverChat conversation is absent or owned by another user', async () => {
    const { app, getOwnedConversation, relatedForConversation, linkConversationTask } = fixture();
    getOwnedConversation.mockResolvedValue(false);
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    const read = await request(app).get(
      `/api/auth/leaf/work/conversations/${conversationId}/related`,
    );
    expect(read.status).toBe(400);
    expect(read.body.error_code).toBe('CONVERSATION_NOT_FOUND');
    const link = await request(app)
      .post(`/api/auth/leaf/work/conversations/${conversationId}/links`)
      .set('Origin', 'http://127.0.0.1')
      .send({ groupId: '764', taskId: 2061 });
    expect(link.status).toBe(400);
    expect(link.body.error_code).toBe('CONVERSATION_NOT_FOUND');
    expect(relatedForConversation).not.toHaveBeenCalled();
    expect(linkConversationTask).not.toHaveBeenCalled();
  });

  test('unlinks only a Task in the conversation-bound Group', async () => {
    const { app, unlinkConversationTask } = fixture();
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    const response = await request(app)
      .delete(`/api/auth/leaf/work/conversations/${conversationId}/links/764/2061`)
      .set('Origin', 'http://127.0.0.1');
    expect(response.status).toBe(200);
    expect(unlinkConversationTask).toHaveBeenCalledWith(owner, conversationId, '764', 2061);
  });

  test('allows exact-ID capture with authenticated Group authorization delegated to service', async () => {
    const { app, captureExactIds } = fixture();
    const input = { groupId: '764', taskIds: [2061] };
    const response = await request(app)
      .post('/api/auth/leaf/work/capture')
      .set('Origin', 'http://127.0.0.1')
      .send(input);
    expect(response.status).toBe(200);
    expect(captureExactIds).toHaveBeenCalledWith(owner, input);
  });

  test('denies unauthenticated exact-ID capture', async () => {
    const { app, captureExactIds } = fixture(false);
    const input = { groupId: '764', taskIds: [2061] };
    const response = await request(app)
      .post('/api/auth/leaf/work/capture')
      .set('Origin', 'http://127.0.0.1')
      .send(input);
    expect(response.status).toBe(401);
    expect(captureExactIds).not.toHaveBeenCalled();
  });
});
