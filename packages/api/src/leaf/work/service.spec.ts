import type { LeafWorkTask } from 'librechat-data-provider';
import type { LeafSystemWorkSync } from './system-sync';
import type { AuthContext } from '../foundation/types';
import type { LeafWorkClient } from './client';
import type { LeafWorkStore } from './store';
import { FoundationError } from '../foundation/types';
import { LeafWorkService } from './service';

const context: AuthContext = {
  tenantId: 'tenant-a',
  riverUserId: 'river-a',
  leafUserId: 'leaf-a',
  sessionId: 'session-a',
};

describe('LeafWorkService bounded batch', () => {
  test('lists shared Group Tasks only after the authorized read check', async () => {
    const db = { query: jest.fn() };
    const withAuthorizedGroupRead = jest
      .fn()
      .mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'))
      .mockImplementationOnce((_context, _groupId, read) => read(db));
    const tasks = jest.fn().mockResolvedValue({
      scope: 'authorized_group_system_captures',
      tasks: [],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: false },
    });
    const service = new LeafWorkService(
      { withAuthorizedGroupRead } as unknown as LeafWorkStore,
      null,
      null,
      { searchTasks: tasks } as unknown as LeafSystemWorkSync,
    );
    const input = {
      query: 'inspection',
      status: 'pending',
      limit: 25,
      offset: 0,
    };
    await expect(service.systemTasks(context, '764', input)).rejects.toThrow('PERMISSION_DENIED');
    expect(tasks).not.toHaveBeenCalled();
    await expect(service.systemTasks(context, '764', input)).resolves.toMatchObject({
      scope: 'authorized_group_system_captures',
      page: { unit: 'tasks', total: 0 },
    });
    expect(tasks).toHaveBeenCalledWith(
      '764',
      { ...input, leafUserId: context.leafUserId },
      db,
    );
    await expect(service.systemTasks(context, '0764', input)).rejects.toThrow('INVALID_WORK_ID');
    expect(tasks).toHaveBeenCalledTimes(1);
  });

  test('guards a shared Task read and never substitutes an account capture', async () => {
    const db = { query: jest.fn() };
    const getTask = jest.fn();
    const withAuthorizedGroupRead = jest
      .fn()
      .mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'))
      .mockImplementation((_owner, _group, read) => read(db));
    const snapshot = {
      scope: 'authorized_group_system_captures',
      groupId: '764',
      taskId: 2124,
    };
    const getTaskForTenant = jest
      .fn()
      .mockResolvedValueOnce(snapshot)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('database unavailable'));
    const service = new LeafWorkService(
      { withAuthorizedGroupRead, getTask } as unknown as LeafWorkStore,
      null,
      null,
      { getTaskForTenant } as unknown as LeafSystemWorkSync,
    );
    await expect(service.systemTask(context, '765', 2124)).rejects.toThrow('PERMISSION_DENIED');
    expect(getTaskForTenant).not.toHaveBeenCalled();
    await expect(service.systemTask(context, '764', 2124)).resolves.toBe(snapshot);
    expect(getTaskForTenant).toHaveBeenCalledWith('tenant-a', '764', 2124, db);
    await expect(service.systemTask(context, '764', 2124)).resolves.toBeNull();
    await expect(service.systemTask(context, '764', 2124)).rejects.toThrow('database unavailable');
    expect(getTask).not.toHaveBeenCalled();
    await expect(service.systemTask(context, '0764', 2124)).rejects.toThrow('INVALID_WORK_ID');
  });
  test('reads shared Work Order relationships only inside the authorized Group scope', async () => {
    const db = { query: jest.fn() };
    const withAuthorizedGroupRead = jest
      .fn()
      .mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'))
      .mockImplementation((_context, _groupId, read) => read(db));
    const tasksForWorkOrder = jest.fn().mockResolvedValue({
      groupId: '764',
      workOrderId: 1142,
      tasks: [],
    });
    const service = new LeafWorkService(
      { withAuthorizedGroupRead } as unknown as LeafWorkStore,
      null,
      null,
      { tasksForWorkOrder } as unknown as LeafSystemWorkSync,
    );
    await expect(
      service.systemTasksForWorkOrder(context, '764', 1142, { limit: 25, offset: 0 }),
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(tasksForWorkOrder).not.toHaveBeenCalled();
    await expect(
      service.systemTasksForWorkOrder(context, '764', 1142, { limit: 25, offset: 0 }),
    ).resolves.toMatchObject({ groupId: '764', workOrderId: 1142 });
    expect(tasksForWorkOrder).toHaveBeenCalledWith('764', 1142, 25, 0, db);
    await expect(
      service.systemTasksForWorkOrder(context, '0764', 1142, { limit: 25, offset: 0 }),
    ).rejects.toThrow('INVALID_WORK_ID');
  });
  test('counts only verified source entry dates from local captures without a live client', async () => {
    const task = (id: number, entryDate: string | null, integrity = 'verified') =>
      ({
        task_id: id,
        source_read_at: '2026-10-05T00:00:00.000Z',
        payload_integrity: integrity,
        source_payload: entryDate ? { ai_tasks: { entry_date: entryDate } } : { ai_tasks: {} },
      }) as unknown as LeafWorkTask;
    const search = jest.fn().mockResolvedValue({
      tasks: [
        task(1, '2026-10-02 10:00:00'),
        task(2, '2026-09-30 10:00:00'),
        task(3, null),
        task(4, '2026-10-03', 'unverified_legacy'),
        task(5, '2026-10-15Tinvalid'),
      ],
      page: { total: 5, limit: 50, hasMore: false },
    });
    const capturedWorkOrderInventory = jest.fn().mockResolvedValue({
      captured: 0,
      lastSourceReadAt: null,
    });
    const capturedWorkOrderIds = jest.fn().mockResolvedValue([1142, 1143]);
    const capturedWorkOrderDateCounts = jest.fn().mockResolvedValue({
      createdInWindow: 0,
      missingOrInvalidEntryDate: 0,
      unverified: 0,
    });
    const service = new LeafWorkService(
      {
        search,
        capturedWorkOrderInventory,
        capturedWorkOrderIds,
        capturedWorkOrderDateCounts,
      } as unknown as LeafWorkStore,
      null,
    );
    await expect(
      service.localWorkDateSummary(context, '764', '2026-10-01', '2026-10-15'),
    ).resolves.toEqual({
      scope: 'current_account_captures_only',
      sourceCompleteness: 'not_established',
      fromDate: '2026-10-01',
      throughDate: '2026-10-15',
      tasks: {
        captured: 5,
        createdInWindow: 1,
        missingOrInvalidEntryDate: 2,
        unverified: 1,
        lastSourceReadAt: '2026-10-05T00:00:00.000Z',
      },
      workOrders: {
        captured: 0,
        referencedIdsInTasks: 2,
        createdInWindow: 0,
        missingOrInvalidEntryDate: 0,
        unverified: 0,
        lastSourceReadAt: null,
      },
    });
    expect(search).toHaveBeenCalledWith(context, {
      groupId: '764',
      limit: 50,
      offset: 0,
    });
  });

  test('rejects invalid local date ranges before a database read', async () => {
    const search = jest.fn();
    const service = new LeafWorkService({ search } as unknown as LeafWorkStore, null);
    await expect(
      service.localWorkDateSummary(context, '764', '2026-02-30', '2026-10-15'),
    ).rejects.toThrow('INVALID_WORK_SEARCH');
    await expect(
      service.localWorkDateSummary(context, '764', '2026-10-15', '2026-10-01'),
    ).rejects.toThrow('INVALID_WORK_SEARCH');
    expect(search).not.toHaveBeenCalled();
  });
  test('checks user Group read scope before returning system-owned counts', async () => {
    const db = { query: jest.fn() };
    const withAuthorizedGroupRead = jest
      .fn()
      .mockRejectedValueOnce(new FoundationError('PERMISSION_DENIED'))
      .mockImplementationOnce((_context, _groupId, read) => read(db));
    const summary = jest.fn().mockResolvedValue({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'complete',
    });
    const service = new LeafWorkService(
      { withAuthorizedGroupRead } as unknown as LeafWorkStore,
      null,
      null,
      { summary } as unknown as LeafSystemWorkSync,
    );
    await expect(
      service.localWorkDateSummary(context, '764', '2026-10-01', '2026-10-15'),
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(summary).not.toHaveBeenCalled();
    await expect(
      service.localWorkDateSummary(context, '764', '2026-10-01', '2026-10-15'),
    ).resolves.toEqual({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'complete',
    });
    expect(summary).toHaveBeenCalledWith('764', '2026-10-01', '2026-10-15', db);
  });
  test('summarizes verified assignments and preserves source urgency labels without inventing a cutoff', async () => {
    const captured = (
      taskId: number,
      assignedAdmin: number | { id_user: number } | null,
      urgencyLevel: string,
      integrity: 'verified' | 'unverified_legacy' = 'verified',
    ) =>
      ({
        task_id: taskId,
        group_id: '764',
        name: `Task ${taskId}`,
        status: 'pending',
        task_payload: {},
        source_payload:
          integrity === 'verified'
            ? {
                assigned_admin: assignedAdmin,
                ai_tasks: {
                  clause_urgency_level: urgencyLevel,
                  clause_urgency_score: 80,
                },
              }
            : null,
        source_tool: 'list_tasks',
        source_read_at: '2026-10-05T00:00:00.000Z',
        captured_at: '2026-10-05T00:00:00.000Z',
        completeness: 'bounded_exact_id',
        payload_integrity: integrity,
        subtask_count: 0,
        subtasks_may_be_truncated: false,
        subtasks: [],
      }) as unknown as LeafWorkTask;
    const tasks = [
      captured(1, 27, 'Critical'),
      captured(2, { id_user: 28 }, 'High'),
      captured(3, null, 'Low'),
      captured(4, null, '', 'unverified_legacy'),
    ];
    const search = jest.fn().mockResolvedValue({
      tasks,
      page: {
        unit: 'tasks',
        limit: 50,
        offset: 0,
        total: tasks.length,
        hasMore: false,
      },
    });
    const service = new LeafWorkService({ search } as unknown as LeafWorkStore, null);

    await expect(
      service.assistantSummary({ ...context, leafUserId: '27' }, '764'),
    ).resolves.toEqual({
      capturedTasks: 4,
      verifiedTasks: 3,
      assignedToCurrentUser: 1,
      assignmentUnverified: 1,
      urgencyLevels: [
        { level: 'Critical', count: 1 },
        { level: 'High', count: 1 },
        { level: 'Low', count: 1 },
      ],
      urgencyLevelMissing: 1,
      urgencyScoresAvailable: 3,
      urgencyDefinition: 'source_values_only',
    });
    expect(search).toHaveBeenCalledWith(
      { ...context, leafUserId: '27' },
      { groupId: '764', limit: 50, offset: 0 },
    );
  });

  test('does not replace a denied store read with a fabricated count', async () => {
    const capturedTaskCountsByGroup = jest
      .fn()
      .mockRejectedValue(new FoundationError('PERMISSION_DENIED'));
    const service = new LeafWorkService(
      { capturedTaskCountsByGroup } as unknown as LeafWorkStore,
      null,
    );
    await expect(service.capturedTaskCountsByGroup(context, ['764'])).rejects.toThrow(
      'PERMISSION_DENIED',
    );
  });

  test('returns group counts from the same guarded work store', async () => {
    const counts = new Map([
      ['764', 42],
      ['765', 0],
    ]);
    const capturedTaskCountsByGroup = jest.fn().mockResolvedValue(counts);
    const service = new LeafWorkService(
      { capturedTaskCountsByGroup } as unknown as LeafWorkStore,
      null,
    );
    await expect(service.capturedTaskCountsByGroup(context, ['764', '765'])).resolves.toBe(counts);
    expect(capturedTaskCountsByGroup).toHaveBeenCalledWith(context, ['764', '765']);
  });

  test('records one source failure while retaining another verified Task', async () => {
    const authorize = jest.fn().mockResolvedValue(undefined);
    const capture = jest.fn().mockResolvedValue('capture-a');
    const recordFailure = jest.fn().mockResolvedValue(undefined);
    const getTask = jest.fn(async (_groupId: string, id: number) => {
      if (id === 2) throw new Error('upstream unavailable');
      return {
        task: { ai_tasks_id: 1 },
        subtasks: [],
        sourceTool: 'get_ai_task_details' as const,
        sourceReadAt: new Date(),
      };
    });
    const store = {
      authorize,
      capture,
      recordFailure,
    } as unknown as LeafWorkStore;
    const client = { getTask } as unknown as LeafWorkClient;
    const service = new LeafWorkService(store, client);
    const result = await service.captureExactIds(context, {
      groupId: '764',
      taskIds: [1, 2],
    });
    expect(result).toEqual({
      completeness: 'bounded_exact_ids',
      results: [
        { taskId: 1, captured: true, captureId: 'capture-a' },
        { taskId: 2, captured: false, errorCode: 'WORK_SOURCE_NOT_VERIFIED' },
      ],
    });
    expect(authorize).toHaveBeenCalledWith(context, '764');
    expect(recordFailure).toHaveBeenCalledTimes(1);
    expect(recordFailure).toHaveBeenCalledWith(context, '764', 2, 'WORK_SOURCE_NOT_VERIFIED');
  });

  test('does not fetch before Group authorization', async () => {
    const getTask = jest.fn();
    const store = {
      authorize: jest.fn().mockRejectedValue(new Error('PERMISSION_DENIED')),
    } as unknown as LeafWorkStore;
    const service = new LeafWorkService(store, {
      getTask,
    } as unknown as LeafWorkClient);
    await expect(
      service.captureExactIds(context, { groupId: '764', taskIds: [1] }),
    ).rejects.toThrow('PERMISSION_DENIED');
    expect(getTask).not.toHaveBeenCalled();
  });

  test('does not downgrade post-fetch session or permission errors into per-Task failures', async () => {
    const getTask = jest.fn().mockResolvedValue({
      task: { ai_tasks_id: 1 },
      subtasks: [],
      sourceTool: 'get_ai_task_details' as const,
      sourceReadAt: new Date(),
    });
    const store = {
      authorize: jest.fn().mockResolvedValue(undefined),
      capture: jest.fn().mockRejectedValue(new FoundationError('SESSION_INVALID')),
      recordFailure: jest.fn(),
    } as unknown as LeafWorkStore;
    const service = new LeafWorkService(store, {
      getTask,
    } as unknown as LeafWorkClient);
    await expect(
      service.captureExactIds(context, { groupId: '764', taskIds: [1] }),
    ).rejects.toThrow('SESSION_INVALID');
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  test('returns a bounded persistence failure for a non-auth database error', async () => {
    const getTask = jest.fn().mockResolvedValue({
      task: { ai_tasks_id: 1 },
      subtasks: [],
      sourceTool: 'get_ai_task_details' as const,
      sourceReadAt: new Date(),
    });
    const store = {
      authorize: jest.fn().mockResolvedValue(undefined),
      capture: jest.fn().mockRejectedValue(new Error('database unavailable')),
      recordFailure: jest.fn(),
    } as unknown as LeafWorkStore;
    const service = new LeafWorkService(store, {
      getTask,
    } as unknown as LeafWorkClient);
    await expect(
      service.captureExactIds(context, { groupId: '764', taskIds: [1] }),
    ).resolves.toEqual({
      completeness: 'bounded_exact_ids',
      results: [{ taskId: 1, captured: false, errorCode: 'WORK_CAPTURE_FAILED' }],
    });
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  test('rejects duplicate IDs instead of double fetching', async () => {
    const store = { authorize: jest.fn() } as unknown as LeafWorkStore;
    const client = { getTask: jest.fn() } as unknown as LeafWorkClient;
    const service = new LeafWorkService(store, client);
    await expect(
      service.captureExactIds(context, { groupId: '764', taskIds: [1, 1] }),
    ).rejects.toThrow('INVALID_WORK_REQUEST');
  });

  test('rejects oversized exact Task batches before authorization or source calls', async () => {
    const authorize = jest.fn();
    const capture = jest.fn();
    const recordFailure = jest.fn();
    const getTask = jest.fn();
    const store = {
      authorize,
      capture,
      recordFailure,
    } as unknown as LeafWorkStore;
    const client = { getTask } as unknown as LeafWorkClient;
    const service = new LeafWorkService(store, client);
    const taskIds = Array.from({ length: 101 }, (_, index) => index + 1);

    await expect(
      service.captureExactIds(context, { groupId: '764', taskIds }),
    ).rejects.toMatchObject({ code: 'INVALID_WORK_REQUEST' });
    expect(authorize).not.toHaveBeenCalled();
    expect(getTask).not.toHaveBeenCalled();
    expect(capture).not.toHaveBeenCalled();
    expect(recordFailure).not.toHaveBeenCalled();
  });
});

describe('LeafWorkService Group synchronization', () => {
  test('records a failed Task-source page without changing an existing local snapshot', async () => {
    const checkpointGroupSyncRun = jest.fn().mockResolvedValue(undefined);
    const store = {
      authorize: jest.fn().mockResolvedValue('snapshot-v1'),
      startGroupSyncRun: jest.fn().mockResolvedValue('run-source-unavailable'),
      checkpointGroupSyncRun,
      finishGroupSyncRun: jest.fn().mockResolvedValue('failed'),
      capture: jest.fn(),
      captureWorkOrder: jest.fn(),
      recordFailure: jest.fn(),
    } as unknown as LeafWorkStore;
    const client = {
      listTaskIds: jest.fn().mockRejectedValue(new FoundationError('WORK_SOURCE_TRANSPORT_FAILED')),
      getTask: jest.fn(),
    } as unknown as LeafWorkClient;
    const service = new LeafWorkService(store, client);

    await expect(service.syncGroup(context, '764')).resolves.toEqual({
      runId: 'run-source-unavailable',
      status: 'failed',
      tasks: { total: null, captured: 0, failed: 0 },
      workOrders: { total: null, captured: 0, failed: 0 },
    });
    expect(store.startGroupSyncRun).toHaveBeenCalledWith(context, '764', {
      sourceTool: 'get_ai_tasks',
      sourceContract: 'leaf-module-mcp-group-cursor-v1',
    });
    expect(checkpointGroupSyncRun).toHaveBeenCalledWith(
      context,
      '764',
      'run-source-unavailable',
      expect.objectContaining({ lastErrorCode: 'SOURCE_PAGE_FAILED' }),
    );
    expect(store.capture).not.toHaveBeenCalled();
    expect(store.captureWorkOrder).not.toHaveBeenCalled();
    expect(store.recordFailure).not.toHaveBeenCalled();
  });

  test('backfills only saved Work Order references without claiming a complete Group inventory', async () => {
    const source = {
      requestedGroupId: '764',
      requestedWorkOrderId: '1016',
      sourceGroupId: 764,
      sourceWorkOrderId: 1016,
      sourceIdentity: 'pms:764:1016',
      sourceTool: 'get_work_orders',
      sourcePayload: JSON.stringify({
        item: {
          id_work_order: 1016,
          id_group: 764,
          title: 'Inspect issue',
          content: 'Inspect the reported issue',
          entry_date: '2026-10-01 10:00:00',
        },
      }),
      sourceReadAt: new Date(),
    };
    const store = {
      authorize: jest.fn().mockResolvedValue('snapshot-v1'),
      capturedWorkOrderIds: jest.fn().mockResolvedValue([1016]),
      captureWorkOrder: jest.fn().mockResolvedValue('capture-1016'),
    } as unknown as LeafWorkStore;
    const readExact = jest.fn().mockResolvedValue(source);
    const service = new LeafWorkService(store, null, {
      readExact,
      listIds: jest.fn(),
    });

    await expect(service.syncCapturedWorkOrders(context, '764')).resolves.toEqual({
      status: 'completed',
      scope: 'captured_references_only',
      referenced: 1,
      captured: 1,
      failed: 0,
      completeness: 'full',
    });
    expect(store.authorize).toHaveBeenCalledWith(context, '764');
    expect(store.capturedWorkOrderIds).toHaveBeenCalledWith(context, '764');
    expect(readExact).toHaveBeenCalledWith(context, '764', 1016);
    expect(store.captureWorkOrder).toHaveBeenCalledWith(context, source);
  });

  test('reports failed source reads without writing a Work Order or claiming a summary', async () => {
    const store = {
      authorize: jest.fn().mockResolvedValue('snapshot-v1'),
      capturedWorkOrderIds: jest.fn().mockResolvedValue([1016]),
      captureWorkOrder: jest.fn(),
    } as unknown as LeafWorkStore;
    const service = new LeafWorkService(store, null, {
      listIds: jest.fn(),
      readExact: jest.fn().mockRejectedValue(new FoundationError('WORK_SOURCE_TRANSPORT_FAILED')),
    });
    await expect(service.syncCapturedWorkOrders(context, '764')).resolves.toEqual({
      status: 'failed',
      scope: 'captured_references_only',
      referenced: 1,
      captured: 0,
      failed: 1,
      completeness: 'none',
    });
    expect(store.captureWorkOrder).not.toHaveBeenCalled();
  });

  test('reports partial completeness when only some referenced Work Orders are captured', async () => {
    const source = {
      requestedGroupId: '764',
      requestedWorkOrderId: '1016',
      sourceGroupId: 764,
      sourceWorkOrderId: 1016,
      sourceIdentity: 'pms:764:1016',
      sourceTool: 'get_work_orders',
      sourcePayload: JSON.stringify({
        item: {
          id_work_order: 1016,
          id_group: 764,
          title: 'Inspect issue',
          content: 'Inspect the reported issue',
          entry_date: '2026-10-01 10:00:00',
        },
      }),
      sourceReadAt: new Date(),
    };
    const store = {
      authorize: jest.fn().mockResolvedValue('snapshot-v1'),
      capturedWorkOrderIds: jest.fn().mockResolvedValue([1016, 1017]),
      captureWorkOrder: jest.fn().mockResolvedValue('capture-1016'),
    } as unknown as LeafWorkStore;
    const readExact = jest
      .fn()
      .mockResolvedValueOnce(source)
      .mockRejectedValueOnce(new FoundationError('WORK_SOURCE_TRANSPORT_FAILED'));
    const service = new LeafWorkService(store, null, {
      readExact,
      listIds: jest.fn(),
    });

    await expect(service.syncCapturedWorkOrders(context, '764')).resolves.toEqual({
      status: 'partial',
      scope: 'captured_references_only',
      referenced: 2,
      captured: 1,
      failed: 1,
      completeness: 'partial',
    });
    expect(store.captureWorkOrder).toHaveBeenCalledTimes(1);
  });

  test('captures source Task/Subtask Work Order references without a Work Order detail reader', async () => {
    const checkpointGroupSyncRun = jest.fn().mockResolvedValue(undefined);
    const store = {
      authorize: jest.fn().mockResolvedValue('snapshot-v1'),
      startGroupSyncRun: jest.fn().mockResolvedValue('run-refs-only'),
      checkpointGroupSyncRun,
      finishGroupSyncRun: jest.fn().mockResolvedValue('partial'),
      capture: jest.fn().mockResolvedValue('task-capture'),
      captureWorkOrder: jest.fn(),
    } as unknown as LeafWorkStore;
    const task = {
      ai_tasks_id: 2061,
      id_group: 764,
      name: 'Inspect',
      status: 'pending',
    };
    const subtask = {
      ai_subtasks_id: 8,
      ai_tasks_id: 2061,
      id_work_order: 1142,
    };
    const source = {
      task,
      subtasks: [subtask],
      subtasksComplete: true,
      sourcePayload: {
        ai_tasks: task,
        ai_subtasks: [subtask],
        assigned_admin: null,
      },
      sourceTool: 'get_ai_task_details' as const,
      sourceReadAt: new Date(),
    };
    const client = {
      listTaskIds: jest.fn().mockResolvedValue({
        ids: [2061],
        total: 1,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'tasks-v1',
      }),
      getTask: jest.fn().mockResolvedValue(source),
    } as unknown as LeafWorkClient;
    const service = new LeafWorkService(store, client);

    await expect(service.syncGroup(context, '764')).resolves.toMatchObject({
      status: 'partial',
      tasks: { total: 1, captured: 1, failed: 0 },
      workOrders: { total: null, captured: 0, failed: 0 },
    });
    expect(store.startGroupSyncRun).toHaveBeenCalledWith(context, '764', {
      sourceTool: 'get_ai_tasks',
      sourceContract: 'leaf-module-mcp-group-cursor-v1',
    });
    expect(store.capture).toHaveBeenCalledWith(context, '764', 2061, source);
    expect(store.captureWorkOrder).not.toHaveBeenCalled();
    expect(checkpointGroupSyncRun).toHaveBeenLastCalledWith(
      context,
      '764',
      'run-refs-only',
      expect.objectContaining({
        lastErrorCode: 'SOURCE_UNAVAILABLE',
        workOrderTotal: null,
      }),
    );
  });

  test('captures every Group Task and full Work Order page before marking sync complete', async () => {
    const authorize = jest.fn().mockResolvedValue(undefined);
    const checkpointGroupSyncRun = jest.fn().mockResolvedValue(undefined);
    const store = {
      authorize,
      startGroupSyncRun: jest.fn().mockResolvedValue('run-1'),
      checkpointGroupSyncRun,
      finishGroupSyncRun: jest.fn().mockResolvedValue('completed'),
      capture: jest.fn().mockResolvedValue('task-capture'),
      captureWorkOrder: jest.fn().mockResolvedValue('order-capture'),
      recordFailure: jest.fn(),
    } as unknown as LeafWorkStore;
    const listTaskIds = jest
      .fn()
      .mockResolvedValueOnce({
        ids: [2061],
        total: 2,
        hasMore: true,
        nextCursor: 'next',
        snapshotAt: 's',
      })
      .mockResolvedValueOnce({
        ids: [2062],
        total: 2,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 's',
      });
    const client = {
      listTaskIds,
      getTask: jest.fn().mockResolvedValue({
        task: {},
        subtasks: [],
        sourceTool: 'get_ai_task_details',
        sourcePayload: {},
        sourceReadAt: new Date(),
      }),
    } as unknown as LeafWorkClient;
    const order = {
      requestedGroupId: '764',
      requestedWorkOrderId: '1142',
      sourceGroupId: 764,
      sourceWorkOrderId: 1142,
      sourceTool: 'get_work_orders',
      sourcePayload: JSON.stringify({
        item: {
          id_work_order: 1142,
          id_group: 764,
          title: 'Inspect',
          content: 'Site inspection',
          entry_date: '2026-10-01',
          status: 'pending',
          priority: 'medium',
        },
      }),
      sourceReadAt: new Date(),
    };
    const workOrderReader = {
      listIds: jest.fn().mockResolvedValue({
        ids: [1142],
        total: 1,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'w',
      }),
      readExact: jest.fn().mockResolvedValue(order),
    };
    const service = new LeafWorkService(store, client, workOrderReader);
    await expect(service.syncGroup(context, '764')).resolves.toEqual({
      runId: 'run-1',
      status: 'completed',
      tasks: { total: 2, captured: 2, failed: 0 },
      workOrders: { total: 1, captured: 1, failed: 0 },
    });
    expect(listTaskIds).toHaveBeenNthCalledWith(2, '764', 'next');
    expect(client.getTask).toHaveBeenCalledWith('764', 2061);
    expect(listTaskIds.mock.invocationCallOrder[1]).toBeLessThan(
      (client.getTask as jest.Mock).mock.invocationCallOrder[0],
    );
    expect(workOrderReader.readExact).toHaveBeenCalledWith(context, '764', 1142);
    expect(checkpointGroupSyncRun).toHaveBeenCalledTimes(5);
  });

  test('does not capture a full Work Order snapshot returned for a different Group or ID', async () => {
    const store = {
      authorize: jest.fn().mockResolvedValue(undefined),
      startGroupSyncRun: jest.fn().mockResolvedValue('run-mismatch'),
      checkpointGroupSyncRun: jest.fn().mockResolvedValue(undefined),
      finishGroupSyncRun: jest.fn().mockResolvedValue('partial'),
      capture: jest.fn().mockResolvedValue('task-capture'),
      captureWorkOrder: jest.fn(),
    } as unknown as LeafWorkStore;
    const task = {
      ai_tasks_id: 2061,
      id_group: 764,
      name: 'Inspect',
      status: 'pending',
    };
    const client = {
      listTaskIds: jest.fn().mockResolvedValue({
        ids: [2061],
        total: 1,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'tasks-v1',
      }),
      getTask: jest.fn().mockResolvedValue({
        task,
        subtasks: [{ ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 }],
        sourcePayload: { ai_tasks: task, ai_subtasks: [] },
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date(),
      }),
    } as unknown as LeafWorkClient;
    const otherGroupOrder = {
      requestedGroupId: '765',
      requestedWorkOrderId: '1142',
      sourceGroupId: 765,
      sourceWorkOrderId: 1142,
      sourceIdentity: 'pms:765:1142',
      sourceTool: 'get_work_orders',
      sourcePayload: JSON.stringify({
        item: {
          id_work_order: 1142,
          id_group: 765,
          title: 'Inspect',
          content: null,
          entry_date: '2026-10-01',
        },
      }),
      sourceReadAt: new Date(),
    };
    const workOrderReader = {
      listIds: jest.fn().mockResolvedValue({
        ids: [1142],
        total: 1,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'orders-v1',
      }),
      readExact: jest.fn().mockResolvedValue(otherGroupOrder),
    };
    const service = new LeafWorkService(store, client, workOrderReader);

    await expect(service.syncGroup(context, '764')).resolves.toMatchObject({
      status: 'partial',
      tasks: { captured: 1 },
      workOrders: { total: 1, captured: 0, failed: 1 },
    });
    expect(store.captureWorkOrder).not.toHaveBeenCalled();
  });

  test('records failed sync when Task pagination returns a changed source total', async () => {
    const checkpointGroupSyncRun = jest.fn().mockResolvedValue(undefined);
    const store = {
      authorize: jest.fn().mockResolvedValue(undefined),
      startGroupSyncRun: jest.fn().mockResolvedValue('run-2'),
      checkpointGroupSyncRun,
      finishGroupSyncRun: jest.fn().mockResolvedValue('partial'),
      capture: jest.fn().mockResolvedValue('capture'),
      recordFailure: jest.fn(),
    } as unknown as LeafWorkStore;
    const client = {
      listTaskIds: jest
        .fn()
        .mockResolvedValueOnce({
          ids: [2061],
          total: 2,
          hasMore: true,
          nextCursor: 'next',
          snapshotAt: 'snapshot-a',
        })
        .mockResolvedValueOnce({
          ids: [2062],
          total: 3,
          hasMore: false,
          nextCursor: null,
          snapshotAt: 'snapshot-b',
        }),
      getTask: jest.fn().mockResolvedValue({
        task: {},
        subtasks: [],
        sourcePayload: {},
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date(),
      }),
    } as unknown as LeafWorkClient;
    const reader = { listIds: jest.fn(), readExact: jest.fn() };
    const service = new LeafWorkService(store, client, reader);
    await expect(service.syncGroup(context, '764')).resolves.toMatchObject({
      status: 'partial',
      tasks: { total: 2, captured: 0, failed: 0 },
      workOrders: { total: null, captured: 0, failed: 0 },
    });
    expect(reader.listIds).not.toHaveBeenCalled();
    expect(checkpointGroupSyncRun).toHaveBeenLastCalledWith(
      context,
      '764',
      'run-2',
      expect.objectContaining({
        lastErrorCode: 'SOURCE_TOTAL_CHANGED',
        taskHasMore: null,
      }),
    );
  });

  test('starts a Group sync without waiting for a slow PMS page', async () => {
    let releasePage:
      | ((value: {
          ids: number[];
          total: number;
          hasMore: false;
          nextCursor: null;
          snapshotAt: string;
        }) => void)
      | undefined;
    const pendingPage = new Promise<{
      ids: number[];
      total: number;
      hasMore: false;
      nextCursor: null;
      snapshotAt: string;
    }>((resolve) => {
      releasePage = resolve;
    });
    const store = {
      authorize: jest.fn().mockResolvedValue(undefined),
      startGroupSyncRun: jest.fn().mockResolvedValue('run-3'),
      checkpointGroupSyncRun: jest.fn().mockResolvedValue(undefined),
      finishGroupSyncRun: jest.fn().mockResolvedValue('completed'),
    } as unknown as LeafWorkStore;
    const client = {
      listTaskIds: jest.fn().mockReturnValue(pendingPage),
    } as unknown as LeafWorkClient;
    const reader = {
      listIds: jest.fn().mockResolvedValue({
        ids: [],
        total: 0,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'w',
      }),
      readExact: jest.fn(),
    };
    const service = new LeafWorkService(store, client, reader);
    const started = await service.startGroupSync(context, '764');
    expect(started).toMatchObject({ runId: 'run-3', status: 'running' });
    expect(store.finishGroupSyncRun).not.toHaveBeenCalled();
    if (!releasePage) throw new Error('TEST_PAGE_PROMISE_UNAVAILABLE');
    releasePage({
      ids: [],
      total: 0,
      hasMore: false,
      nextCursor: null,
      snapshotAt: 's',
    });
    await expect(started.completion).resolves.toMatchObject({
      status: 'completed',
      tasks: { total: 0, captured: 0 },
      workOrders: { total: 0, captured: 0 },
    });
  });

  test('stops a Group sync on local capture failure instead of misreporting a source miss', async () => {
    const checkpointGroupSyncRun = jest.fn().mockResolvedValue(undefined);
    const capture = jest.fn().mockRejectedValue(new Error('database unavailable'));
    const recordFailure = jest.fn();
    const store = {
      authorize: jest.fn().mockResolvedValue(undefined),
      startGroupSyncRun: jest.fn().mockResolvedValue('run-db'),
      checkpointGroupSyncRun,
      finishGroupSyncRun: jest.fn().mockResolvedValue('partial'),
      capture,
      recordFailure,
    } as unknown as LeafWorkStore;
    const client = {
      listTaskIds: jest.fn().mockResolvedValue({
        ids: [2061, 2062],
        total: 2,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 's',
      }),
      getTask: jest.fn().mockResolvedValue({
        task: {},
        subtasks: [],
        sourcePayload: {},
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date(),
      }),
    } as unknown as LeafWorkClient;
    const reader = { listIds: jest.fn(), readExact: jest.fn() };
    const service = new LeafWorkService(store, client, reader);
    await expect(service.syncGroup(context, '764')).resolves.toMatchObject({
      status: 'partial',
      tasks: { total: 2, captured: 0, failed: 0 },
    });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(recordFailure).not.toHaveBeenCalled();
    expect(reader.listIds).not.toHaveBeenCalled();
    expect(checkpointGroupSyncRun).toHaveBeenLastCalledWith(
      context,
      '764',
      'run-db',
      expect.objectContaining({ lastErrorCode: 'PERSISTENCE_FAILED' }),
    );
  });
});
