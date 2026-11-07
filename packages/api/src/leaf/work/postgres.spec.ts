import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import type { AuthContext, VerifiedIdentity } from '../foundation/types';
import { LeafFoundation } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafWorkStore } from './store';

const integration = process.env.LEAF_WORK_PG_TEST === '1' ? describe : describe.skip;

integration('bounded work data in task-owned PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 3,
  });
  const tenantId = `work-test-${randomUUID()}`;
  const otherTenantId = `${tenantId}-other`;
  const context = (suffix: string, tenant = tenantId): AuthContext => ({
    tenantId: tenant,
    riverUserId: `river-${suffix}`,
    leafUserId: `leaf-${suffix}`,
    sessionId: `session-${suffix}`,
  });
  const identity = (suffix: string): VerifiedIdentity => ({
    leafUserId: `leaf-${suffix}`,
    email: `${suffix}@example.test`,
    name: '',
    memberships: [
      { groupId: '1', name: 'Synthetic Group 1', roles: ['ROLE_COMMUNITY_MANAGER'] },
      { groupId: '2', name: 'Synthetic Group 2', roles: ['ROLE_COMMUNITY_MANAGER'] },
    ],
  });
  const foundation = new LeafFoundation({
    pool,
    accessClient: { getUserAccess: async (userId, groupId) => accessFixture(userId, groupId) },
  });
  const store = new LeafWorkStore(pool, foundation);
  let initialized = false;

  beforeAll(async () => {
    const check = await pool.query('SELECT current_database() AS name');
    if (check.rows[0].name !== 'leaf_foundation_test')
      throw new Error('WORK_TEST_REQUIRES_TASK_OWNED_DATABASE');
    await foundation.bootstrap();
    await store.bootstrap();
    initialized = true;
    for (const suffix of ['a', 'b']) {
      await foundation.bindSession(context(suffix), identity(suffix), new Date('2027-01-01'));
      const outcome = await foundation.refresh(context(suffix), 'login', {
        requestId: randomUUID(),
      });
      if (!outcome.success) throw new Error('SYNTHETIC_ACCESS_REFRESH_FAILED');
    }
  });

  afterAll(async () => {
    if (!initialized) {
      await pool.end();
      return;
    }
    for (const testTenant of [tenantId, otherTenantId]) {
      const owner = [testTenant];
      await pool.query(
        `DELETE FROM leaf_foundation.work_order_subtask_references WHERE tenant_id=$1`,
        owner,
      );
      await pool.query(`DELETE FROM leaf_foundation.work_order_captures WHERE tenant_id=$1`, owner);
      await pool.query(
        `DELETE FROM leaf_foundation.work_capture_attempts WHERE tenant_id=$1`,
        owner,
      );
      await pool.query(
        `DELETE FROM leaf_foundation.work_group_sync_runs WHERE tenant_id=$1`,
        owner,
      );
      await pool.query(
        `DELETE FROM leaf_foundation.work_conversation_links WHERE tenant_id=$1`,
        owner,
      );
      await pool.query(
        `DELETE FROM leaf_foundation.work_subtask_captures WHERE capture_id IN
        (SELECT capture_id FROM leaf_foundation.work_task_captures WHERE tenant_id=$1)`,
        owner,
      );
      await pool.query(`DELETE FROM leaf_foundation.work_task_captures WHERE tenant_id=$1`, owner);
      for (const table of [
        'audits',
        'jobs',
        'rooms',
        'scopes',
        'snapshots',
        'memberships',
        'sessions',
        'identities',
        'identity_leases',
      ]) {
        await pool.query(`DELETE FROM leaf_foundation.${table} WHERE tenant_id=$1`, owner);
      }
    }
    await pool.end();
  });

  test('persists all source columns, preserves Work Order reference and isolates accounts', async () => {
    const task = {
      ai_tasks_id: 2061,
      id_group: 1,
      name: 'Synthetic task',
      status: 'pending',
      source_content: 'synthetic original content',
      id_house: 42,
      primary_ai_complaints_id: 801,
    };
    const subtasks = [
      {
        ai_subtasks_id: 9001,
        ai_tasks_id: 2061,
        id_work_order: 1142,
        action: 'synthetic repair step',
      },
    ];
    const captureId = await store.capture(context('a'), '1', 2061, {
      sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: { id_user: 27 } },
      task,
      subtasks,
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-09-30T00:00:00Z'),
    });
    const mine = await store.search(context('a'), { groupId: '1', query: '1142' });
    expect(mine.tasks).toHaveLength(1);
    expect(mine.page).toEqual({ unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false });
    expect(mine.tasks[0]).toMatchObject({
      task_payload: task,
      source_payload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: { id_user: 27 } },
      completeness: 'bounded_exact_id',
      subtasks: [{ work_order_id: 1142, payload: subtasks[0] }],
    });
    expect(await store.getTask(context('a'), '1', 2061)).toMatchObject({
      task_id: 2061,
      task_payload: task,
      subtasks: [{ subtask_id: 9001, work_order_id: 1142, payload: subtasks[0] }],
    });
    expect(await store.getTask(context('b'), '1', 2061)).toBeNull();
    expect(await store.getTask(context('a'), '2', 2061)).toBeNull();
    expect((await store.search(context('b'), { groupId: '1' })).tasks).toEqual([]);
    expect((await store.search(context('a'), { groupId: '2' })).tasks).toEqual([]);
    await store.recordFailure(context('a'), '1', 2062, 'WORK_SOURCE_MISMATCH');
    expect(await store.recentAttempts(context('a'), '1')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ outcome: 'failed', error_code: 'WORK_SOURCE_NOT_VERIFIED' }),
        expect.objectContaining({ outcome: 'captured', capture_id: captureId }),
      ]),
    );
    expect(await store.recentAttempts(context('b'), '1')).toEqual([]);
    const before = await pool.query(
      `SELECT count(*)::int AS count FROM leaf_foundation.work_task_captures
      WHERE tenant_id=$1`,
      [tenantId],
    );
    await expect(
      store.capture(context('a'), '1', 2062, {
        sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: { id_user: 27 } },
        task,
        subtasks,
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date('2026-09-30T00:00:00Z'),
      }),
    ).rejects.toThrow('WORK_SOURCE_MISMATCH');
    const after = await pool.query(
      `SELECT count(*)::int AS count FROM leaf_foundation.work_task_captures
      WHERE tenant_id=$1`,
      [tenantId],
    );
    expect(after.rows[0].count).toBe(before.rows[0].count);
  });

  test('isolates identical captured Task IDs across tenants', async () => {
    const taskId = 2099;
    const otherContext = context('a', otherTenantId);
    await foundation.bindSession(otherContext, identity('a'), new Date('2027-01-01'));
    const refreshed = await foundation.refresh(otherContext, 'login', { requestId: randomUUID() });
    expect(refreshed.success).toBe(true);

    for (const [owner, name] of [
      [context('a'), 'Primary tenant capture'],
      [otherContext, 'Secondary tenant capture'],
    ] as const) {
      const task = { ai_tasks_id: taskId, id_group: 1, name, status: 'pending' };
      await store.capture(owner, '1', taskId, {
        sourcePayload: { ai_tasks: task, ai_subtasks: [], assigned_admin: null },
        task,
        subtasks: [],
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date('2026-09-30T00:00:00Z'),
      });
    }

    await expect(store.getTask(context('a'), '1', taskId)).resolves.toMatchObject({
      name: 'Primary tenant capture',
    });
    await expect(store.getTask(otherContext, '1', taskId)).resolves.toMatchObject({
      name: 'Secondary tenant capture',
    });
  });

  test('rejects rebinding one RiverChat identity to a different LEAF user', async () => {
    const original = context('a');
    const taskId = 2190;
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Identity-scoped task',
      status: 'pending',
    };
    const subtasks = [{ ai_subtasks_id: 9290, ai_tasks_id: taskId, id_work_order: 1150 }];
    const sourceInput = {
      sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: null },
      task,
      subtasks,
      sourceTool: 'get_ai_task_details' as const,
      sourceReadAt: new Date('2026-10-01T00:00:00Z'),
    };
    const captureId = await store.capture(original, '1', taskId, sourceInput);
    const conversationId = randomUUID();
    await store.linkConversationTask(original, conversationId, '1', taskId);

    const switched: AuthContext = {
      ...original,
      leafUserId: 'leaf-switch',
      sessionId: `session-switch-${randomUUID()}`,
    };
    await expect(
      foundation.bindSession(switched, identity('switch'), new Date('2027-01-01')),
    ).rejects.toThrow('IDENTITY_REBIND_FORBIDDEN');
    const currentIdentity = await pool.query(
      `SELECT leaf_user_id FROM leaf_foundation.identities
       WHERE tenant_id=$1 AND river_user_id=$2`,
      [original.tenantId, original.riverUserId],
    );
    expect(currentIdentity.rows).toEqual([{ leaf_user_id: original.leafUserId }]);
    await expect(store.getTask(original, '1', taskId)).resolves.toMatchObject({
      capture_id: captureId,
      task_id: taskId,
    });
    await expect(
      store.relatedForConversation(original, conversationId, ['1']),
    ).resolves.toMatchObject([{ task_id: taskId, name: task.name }]);
  });

  test('versions opaque Work Order snapshots and links exact Task/Subtask captures by identity', async () => {
    const groupId = '1';
    const workOrderId = 1181;
    const beforeTaskId = 2181;
    const afterTaskId = 2182;
    const beforeTask = {
      ai_tasks_id: beforeTaskId,
      id_group: 1,
      name: 'Task captured before Work Order',
      status: 'pending',
    };
    const beforeSubtask = {
      ai_subtasks_id: 9181,
      ai_tasks_id: beforeTaskId,
      id_work_order: workOrderId,
      action: 'source step before snapshot',
    };
    const beforeTaskCaptureId = await store.capture(context('a'), groupId, beforeTaskId, {
      sourcePayload: {
        ai_tasks: beforeTask,
        ai_subtasks: [beforeSubtask],
        assigned_admin: null,
      },
      task: beforeTask,
      subtasks: [beforeSubtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-01T08:00:00Z'),
    });

    const captureWorkOrder = (sourcePayload: unknown, sourceReadAt: Date) =>
      store.captureWorkOrder(context('a'), {
        requestedGroupId: groupId,
        requestedWorkOrderId: String(workOrderId),
        sourceGroupId: 1,
        sourceWorkOrderId: workOrderId,
        sourceIdentity: 'synthetic-test-source',
        sourceTool: 'synthetic-work-order-detail',
        sourcePayload: JSON.stringify(sourcePayload),
        sourceReadAt,
      });

    await expect(
      store.captureWorkOrder(context('a'), {
        requestedGroupId: groupId,
        requestedWorkOrderId: String(workOrderId),
        sourceGroupId: 2,
        sourceWorkOrderId: workOrderId,
        sourceIdentity: 'synthetic-test-source',
        sourceTool: 'synthetic-work-order-detail',
        sourcePayload: { mustNotPersist: true },
        sourceReadAt: new Date('2026-10-01T08:30:00Z'),
      }),
    ).rejects.toThrow('WORK_SOURCE_MISMATCH');
    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).resolves.toBeNull();

    const firstPayload = {
      externalShapeIsUnknown: { originalOrder: ['opaque-a', 'opaque-b'] },
      item: { id_work_order: workOrderId, id_group: 1, ai_subtasks_id: 9182 },
      originalText: 'Synthetic source payload',
    };
    const firstCaptureId = await captureWorkOrder(firstPayload, new Date('2026-10-01T09:00:00Z'));
    await expect(
      pool.query(
        `INSERT INTO leaf_foundation.work_order_subtask_references
          (work_order_capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
           task_capture_id,subtask_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          firstCaptureId,
          tenantId,
          'river-a',
          'leaf-a',
          groupId,
          workOrderId,
          beforeTaskCaptureId,
          beforeSubtask.ai_subtasks_id + 1,
        ],
      ),
    ).rejects.toMatchObject({ code: '23503' });

    const duplicateCaptureId = await captureWorkOrder(
      {
        originalText: 'Synthetic source payload',
        externalShapeIsUnknown: { originalOrder: ['opaque-a', 'opaque-b'] },
        item: { id_work_order: workOrderId, id_group: 1, ai_subtasks_id: 9182 },
      },
      new Date('2026-10-01T10:00:00Z'),
    );
    const staleDuplicateId = await captureWorkOrder(firstPayload, new Date('2026-10-01T09:30:00Z'));
    expect(duplicateCaptureId).toBe(firstCaptureId);
    expect(staleDuplicateId).toBe(firstCaptureId);

    const changedPayload = {
      externalShapeIsUnknown: { originalOrder: ['opaque-a', 'opaque-c'] },
      item: { id_work_order: workOrderId, id_group: 1, ai_subtasks_id: 9182 },
      originalText: 'Changed synthetic source payload',
    };
    const changedCaptureId = await captureWorkOrder(
      changedPayload,
      new Date('2026-10-01T11:00:00Z'),
    );
    expect(changedCaptureId).not.toBe(firstCaptureId);

    const afterTask = {
      ai_tasks_id: afterTaskId,
      id_group: 1,
      name: 'Task captured after Work Order',
      status: 'pending',
    };
    const afterSubtask = {
      ai_subtasks_id: 9182,
      ai_tasks_id: afterTaskId,
      id_work_order: workOrderId,
      action: 'source step after snapshot',
    };
    const afterTaskCaptureId = await store.capture(context('a'), groupId, afterTaskId, {
      sourcePayload: { ai_tasks: afterTask, ai_subtasks: [afterSubtask], assigned_admin: null },
      task: afterTask,
      subtasks: [afterSubtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-01T12:00:00Z'),
    });
    const updatedAfterTask = { ...afterTask, status: 'in_progress' };
    const latestAfterTaskCaptureId = await store.capture(context('a'), groupId, afterTaskId, {
      sourcePayload: {
        ai_tasks: updatedAfterTask,
        ai_subtasks: [afterSubtask],
        assigned_admin: null,
      },
      task: updatedAfterTask,
      subtasks: [afterSubtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-01T12:30:00Z'),
    });
    expect(latestAfterTaskCaptureId).not.toBe(afterTaskCaptureId);

    const detail = await store.getWorkOrder(context('a'), groupId, workOrderId, {
      limit: 1,
      offset: 0,
    });
    expect(detail).toMatchObject({
      capture_id: changedCaptureId,
      work_order_id: workOrderId,
      source_payload: changedPayload,
      reference_completeness: 'captured_only_unconfirmed',
      subtask_references_page: {
        unit: 'subtask_references',
        limit: 1,
        offset: 0,
        total: 2,
        hasMore: true,
      },
      subtask_references: [
        expect.objectContaining({
          task_capture_id: latestAfterTaskCaptureId,
          task_id: afterTaskId,
          subtask_id: afterSubtask.ai_subtasks_id,
          subtask_payload: afterSubtask,
          payload_integrity: 'verified',
        }),
      ],
    });
    const nextDetailPage = await store.getWorkOrder(context('a'), groupId, workOrderId, {
      limit: 1,
      offset: 1,
    });
    expect(nextDetailPage).toMatchObject({
      subtask_references_page: {
        unit: 'subtask_references',
        limit: 1,
        offset: 1,
        total: 2,
        hasMore: false,
      },
      subtask_references: [
        expect.objectContaining({
          task_capture_id: beforeTaskCaptureId,
          task_id: beforeTaskId,
          subtask_id: beforeSubtask.ai_subtasks_id,
          payload_integrity: 'verified',
        }),
      ],
    });
    const linkedTasksPage = await store.workOrderReferences(context('a'), groupId, workOrderId, {
      limit: 1,
      offset: 0,
    });
    expect(linkedTasksPage.page).toEqual({
      unit: 'tasks',
      limit: 1,
      offset: 0,
      total: 2,
      hasMore: true,
    });
    expect(linkedTasksPage.tasks).toHaveLength(1);
    expect(linkedTasksPage.tasks[0]?.subtasks[0]?.payload_integrity).toBe('verified');
    const linkedCaptureVersions = await pool.query(
      `SELECT COUNT(*)::int AS count FROM leaf_foundation.work_order_subtask_references r
       JOIN leaf_foundation.work_task_captures t ON t.capture_id=r.task_capture_id
       WHERE r.work_order_capture_id=$1 AND t.task_id=$2 AND r.subtask_id=$3`,
      [changedCaptureId, afterTaskId, afterSubtask.ai_subtasks_id],
    );
    expect(linkedCaptureVersions.rows[0].count).toBe(2);
    expect(detail?.subtask_references_page.total).toBe(2);
    const history = await pool.query(
      `SELECT capture_id,source_payload,source_read_at,captured_at
       FROM leaf_foundation.work_order_captures
       WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
         AND group_id=$4 AND work_order_id=$5
       ORDER BY source_read_at,captured_at,capture_id`,
      [tenantId, 'river-a', 'leaf-a', groupId, workOrderId],
    );
    expect(history.rows).toHaveLength(2);
    expect(history.rows[0]).toMatchObject({
      capture_id: firstCaptureId,
      source_payload: firstPayload,
      source_read_at: new Date('2026-10-01T10:00:00Z'),
    });
    expect(history.rows[1]).toMatchObject({
      capture_id: changedCaptureId,
      source_payload: changedPayload,
    });

    await expect(store.getWorkOrder(context('b'), groupId, workOrderId)).resolves.toBeNull();
    await expect(store.getWorkOrder(context('a'), '2', workOrderId)).resolves.toBeNull();
    const otherTenant = context('a', otherTenantId);
    const otherTenantCapture = await store.captureWorkOrder(otherTenant, {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: groupId,
      sourceWorkOrderId: String(workOrderId),
      sourceIdentity: 'synthetic-test-source',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({ isolatedTenant: true }),
      sourceReadAt: new Date('2026-10-01T13:00:00Z'),
    });
    await expect(store.getWorkOrder(otherTenant, groupId, workOrderId)).resolves.toMatchObject({
      capture_id: otherTenantCapture,
      source_payload: { isolatedTenant: true },
      subtask_references: [],
    });
    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).resolves.toMatchObject({
      capture_id: changedCaptureId,
      source_payload: changedPayload,
    });
  });

  test('preserves hashless legacy links as explicitly unverified on both Work Order read paths', async () => {
    const groupId = '1';
    const workOrderId = 1283;
    const taskId = 2283;
    const subtaskId = 9283;
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Legacy linked task',
      status: 'pending',
    };
    const subtask = { ai_subtasks_id: subtaskId, ai_tasks_id: taskId, id_work_order: workOrderId };
    const captureId = await store.capture(context('a'), groupId, taskId, {
      sourcePayload: { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null },
      task,
      subtasks: [subtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-01T14:00:00Z'),
    });
    await expect(store.capturedWorkOrderIds(context('a'), groupId)).resolves.toContain(workOrderId);
    await store.captureWorkOrder(context('a'), {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: 1,
      sourceWorkOrderId: workOrderId,
      sourceIdentity: 'synthetic-legacy-source',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({
        item: { id_group: 1, id_work_order: workOrderId, ai_subtasks_id: subtaskId },
        ticket: workOrderId,
      }),
      sourceReadAt: new Date('2026-10-01T14:01:00Z'),
    });
    await pool.query(
      `UPDATE leaf_foundation.work_task_captures SET source_payload_hash=NULL
       WHERE capture_id=$1`,
      [captureId],
    );
    await pool.query(
      `UPDATE leaf_foundation.work_subtask_captures SET source_payload_hash=NULL
       WHERE capture_id=$1 AND subtask_id=$2`,
      [captureId, subtaskId],
    );
    await expect(store.capturedWorkOrderIds(context('a'), groupId)).resolves.not.toContain(
      workOrderId,
    );

    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).resolves.toMatchObject({
      reference_completeness: 'captured_only_unconfirmed',
      subtask_references_page: { unit: 'subtask_references', total: 1 },
      subtask_references: [{ payload_integrity: 'unverified_legacy' }],
    });
    await expect(
      store.workOrderReferences(context('a'), groupId, workOrderId),
    ).resolves.toMatchObject({
      page: { unit: 'tasks', total: 1 },
      tasks: [{ subtasks: [{ payload_integrity: 'unverified_legacy' }] }],
    });
    const hashes = await pool.query(
      `SELECT t.source_payload_hash AS task_hash,s.source_payload_hash AS subtask_hash
       FROM leaf_foundation.work_task_captures t
       JOIN leaf_foundation.work_subtask_captures s ON s.capture_id=t.capture_id
       WHERE t.capture_id=$1 AND s.subtask_id=$2`,
      [captureId, subtaskId],
    );
    expect(hashes.rows[0]).toEqual({ task_hash: null, subtask_hash: null });
  });

  test('resolves Work Order/Subtask links from the Task-side Work Order ID', async () => {
    const groupId = '1';
    const cases = [
      { side: 'task' as const, label: 'missing', value: undefined },
      { side: 'task' as const, label: 'null', value: null },
      { side: 'task' as const, label: 'zero', value: 0 },
      { side: 'task' as const, label: 'mismatched', value: 'mismatch' },
      { side: 'work-order' as const, label: 'missing', value: undefined },
      { side: 'work-order' as const, label: 'null', value: null },
      { side: 'work-order' as const, label: 'zero', value: 0 },
      { side: 'work-order' as const, label: 'mismatched', value: 'mismatch' },
    ];

    for (const [index, testCase] of cases.entries()) {
      const taskId = 3_100_000 + index;
      const workOrderId = 1_600_000 + index;
      const subtaskId = 4_100_000 + index;
      const task = {
        ai_tasks_id: taskId,
        id_group: 1,
        name: `Source link ${testCase.side} ${testCase.label}`,
        status: 'pending',
      };
      const sourceSubtask: Record<string, unknown> = {
        ai_subtasks_id: subtaskId,
        ai_tasks_id: taskId,
      };
      if (testCase.side === 'task') {
        if (testCase.value !== undefined)
          sourceSubtask.id_work_order =
            testCase.value === 'mismatch' ? workOrderId + 10_000 : testCase.value;
      } else {
        sourceSubtask.id_work_order = workOrderId;
      }
      const taskCapture = () =>
        store.capture(context('a'), groupId, taskId, {
          sourcePayload: { ai_tasks: task, ai_subtasks: [sourceSubtask], assigned_admin: null },
          task,
          subtasks: [sourceSubtask],
          sourceTool: 'get_ai_task_details',
          sourceReadAt: new Date(Date.UTC(2026, 9, 20, 0, 0, index)),
        });
      let sourceWorkOrderSubtaskId: unknown = subtaskId;
      if (testCase.side === 'work-order') {
        if (testCase.value === undefined) sourceWorkOrderSubtaskId = undefined;
        else if (testCase.value === null) sourceWorkOrderSubtaskId = null;
        else if (testCase.value === 'mismatch') sourceWorkOrderSubtaskId = subtaskId + 10_000;
        else sourceWorkOrderSubtaskId = testCase.value;
      }
      const workOrderCapture = () =>
        store.captureWorkOrder(context('a'), {
          requestedGroupId: groupId,
          requestedWorkOrderId: String(workOrderId),
          sourceGroupId: 1,
          sourceWorkOrderId: workOrderId,
          sourceIdentity: `synthetic-bidirectional-${index}`,
          sourceTool: 'synthetic-work-order-detail',
          sourcePayload: JSON.stringify({
            item: {
              id_group: 1,
              id_work_order: workOrderId,
              ...(sourceWorkOrderSubtaskId === undefined
                ? {}
                : { ai_subtasks_id: sourceWorkOrderSubtaskId }),
            },
          }),
          sourceReadAt: new Date(Date.UTC(2026, 9, 20, 1, 0, index)),
        });

      let taskCaptureId: string;
      let workOrderCaptureId: string;
      if (testCase.side === 'task') {
        workOrderCaptureId = await workOrderCapture();
        taskCaptureId = await taskCapture();
      } else {
        taskCaptureId = await taskCapture();
        workOrderCaptureId = await workOrderCapture();
      }

      const references = await pool.query(
        `SELECT COUNT(*)::int AS count FROM leaf_foundation.work_order_subtask_references
         WHERE work_order_capture_id=$1 AND task_capture_id=$2 AND subtask_id=$3`,
        [workOrderCaptureId, taskCaptureId, subtaskId],
      );
      const linkedFromTask = testCase.side === 'work-order';
      expect(references.rows[0].count).toBe(linkedFromTask ? 1 : 0);
      await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).resolves.toMatchObject({
        subtask_references_page: { total: linkedFromTask ? 1 : 0 },
        subtask_references: linkedFromTask ? [{ task_id: taskId, subtask_id: subtaskId }] : [],
      });
      await expect(
        store.workOrderReferences(context('a'), groupId, workOrderId),
      ).resolves.toMatchObject({
        page: { total: linkedFromTask ? 1 : 0 },
        tasks: linkedFromTask ? [{ task_id: taskId }] : [],
      });
    }
  });

  test('preserves stale one-sided reference rows but omits them from both verified read paths', async () => {
    const groupId = '1';
    const taskId = 3_200_001;
    const workOrderId = 1_700_001;
    const subtaskId = 4_200_001;
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Preserved stale reference',
      status: 'pending',
    };
    const subtask = { ai_subtasks_id: subtaskId, ai_tasks_id: taskId, id_work_order: workOrderId };
    const taskCaptureId = await store.capture(context('a'), groupId, taskId, {
      sourcePayload: { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null },
      task,
      subtasks: [subtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-20T02:00:00Z'),
    });
    const workOrderCaptureId = await store.captureWorkOrder(context('a'), {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: 1,
      sourceWorkOrderId: workOrderId,
      sourceIdentity: 'synthetic-stale-reference',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({
        item: { id_group: 1, id_work_order: workOrderId, ai_subtasks_id: subtaskId },
      }),
      sourceReadAt: new Date('2026-10-20T02:01:00Z'),
    });
    const originalCapture = await pool.query(
      `SELECT source_payload,source_payload_hash FROM leaf_foundation.work_task_captures
       WHERE capture_id=$1`,
      [taskCaptureId],
    );

    const oneSidedSource = {
      ai_tasks: task,
      ai_subtasks: [{ ai_subtasks_id: subtaskId, ai_tasks_id: taskId }],
      assigned_admin: null,
    };
    await pool.query(
      `UPDATE leaf_foundation.work_task_captures SET source_payload=$2::jsonb,
        source_payload_hash=NULL WHERE capture_id=$1`,
      [taskCaptureId, JSON.stringify(oneSidedSource)],
    );

    const preserved = await pool.query(
      `SELECT COUNT(*)::int AS count FROM leaf_foundation.work_order_subtask_references
       WHERE work_order_capture_id=$1 AND task_capture_id=$2 AND subtask_id=$3`,
      [workOrderCaptureId, taskCaptureId, subtaskId],
    );
    expect(preserved.rows[0].count).toBe(1);
    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).resolves.toMatchObject({
      subtask_references_page: { total: 0 },
      subtask_references: [],
    });
    await expect(
      store.workOrderReferences(context('a'), groupId, workOrderId),
    ).resolves.toMatchObject({
      page: { total: 0 },
      tasks: [],
    });
    const stillPreserved = await pool.query(
      `SELECT COUNT(*)::int AS count FROM leaf_foundation.work_order_subtask_references
       WHERE work_order_capture_id=$1 AND task_capture_id=$2 AND subtask_id=$3`,
      [workOrderCaptureId, taskCaptureId, subtaskId],
    );
    expect(stillPreserved.rows[0].count).toBe(1);
    await pool.query(
      `UPDATE leaf_foundation.work_task_captures SET source_payload=$2,source_payload_hash=$3
       WHERE capture_id=$1`,
      [
        taskCaptureId,
        originalCapture.rows[0].source_payload,
        originalCapture.rows[0].source_payload_hash,
      ],
    );
  });

  test('fails closed on PostgreSQL hash tampering and embedded Task/Subtask identity mismatch', async () => {
    const groupId = '1';
    const workOrderId = 1284;
    const taskId = 2284;
    const subtaskId = 9284;
    const task = { ai_tasks_id: taskId, id_group: 1, name: 'Integrity task', status: 'pending' };
    const subtask = { ai_subtasks_id: subtaskId, ai_tasks_id: taskId, id_work_order: workOrderId };
    const captureId = await store.capture(context('a'), groupId, taskId, {
      sourcePayload: { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null },
      task,
      subtasks: [subtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-01T15:00:00Z'),
    });
    const conversationId = randomUUID();
    await store.linkConversationTask(context('a'), conversationId, groupId, taskId);
    await store.captureWorkOrder(context('a'), {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: 1,
      sourceWorkOrderId: workOrderId,
      sourceIdentity: 'synthetic-integrity-source',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({ ticket: workOrderId }),
      sourceReadAt: new Date('2026-10-01T15:01:00Z'),
    });
    const originalHashes = await pool.query(
      `SELECT t.source_payload_hash AS task_hash,s.source_payload_hash AS subtask_hash
       FROM leaf_foundation.work_task_captures t
       JOIN leaf_foundation.work_subtask_captures s ON s.capture_id=t.capture_id
       WHERE t.capture_id=$1 AND s.subtask_id=$2`,
      [captureId, subtaskId],
    );
    const { task_hash: taskHash, subtask_hash: subtaskHash } = originalHashes.rows[0] as {
      task_hash: string;
      subtask_hash: string;
    };

    await pool.query(
      `UPDATE leaf_foundation.work_task_captures SET source_payload_hash='tampered'
       WHERE capture_id=$1`,
      [captureId],
    );
    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await expect(store.search(context('a'), { groupId, query: String(taskId) })).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await expect(store.getTask(context('a'), groupId, taskId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await expect(
      store.relatedForConversation(context('a'), conversationId, [groupId]),
    ).rejects.toThrow('STORED_WORK_PAYLOAD_HASH_MISMATCH');
    await expect(store.workOrderReferences(context('a'), groupId, workOrderId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await pool.query(
      `UPDATE leaf_foundation.work_task_captures SET source_payload_hash=$2 WHERE capture_id=$1`,
      [captureId, taskHash],
    );

    await pool.query(
      `UPDATE leaf_foundation.work_subtask_captures SET source_payload_hash='tampered'
       WHERE capture_id=$1 AND subtask_id=$2`,
      [captureId, subtaskId],
    );
    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await expect(store.search(context('a'), { groupId, query: String(taskId) })).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await expect(store.getTask(context('a'), groupId, taskId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await expect(
      store.relatedForConversation(context('a'), conversationId, [groupId]),
    ).rejects.toThrow('STORED_WORK_PAYLOAD_HASH_MISMATCH');
    await expect(store.workOrderReferences(context('a'), groupId, workOrderId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
    await pool.query(
      `UPDATE leaf_foundation.work_subtask_captures SET source_payload_hash=$3
       WHERE capture_id=$1 AND subtask_id=$2`,
      [captureId, subtaskId, subtaskHash],
    );

    await pool.query(
      `UPDATE leaf_foundation.work_subtask_captures
       SET payload=jsonb_set(payload,'{ai_tasks_id}','9999'::jsonb),source_payload_hash=NULL
       WHERE capture_id=$1 AND subtask_id=$2`,
      [captureId, subtaskId],
    );
    await expect(store.getWorkOrder(context('a'), groupId, workOrderId)).rejects.toThrow(
      'STORED_WORK_REFERENCE_IDENTITY_MISMATCH',
    );
    await expect(store.workOrderReferences(context('a'), groupId, workOrderId)).rejects.toThrow(
      'STORED_WORK_REFERENCE_IDENTITY_MISMATCH',
    );
  });

  test('uses PostgreSQL JSONB bytes for payload writes and reads and caps reference pages before payload fetch', async () => {
    const groupId = '1';
    const byteLimit = 1024 * 1024;
    const exactCompactBoundary = { value: 'x'.repeat(byteLimit - 12) };
    expect(Buffer.byteLength(JSON.stringify(exactCompactBoundary), 'utf8')).toBe(byteLimit);
    const jsonbBoundary = await pool.query(`SELECT octet_length($1::jsonb::text)::int AS bytes`, [
      JSON.stringify(exactCompactBoundary),
    ]);
    expect(jsonbBoundary.rows[0].bytes).toBeGreaterThan(byteLimit);
    await expect(
      store.captureWorkOrder(context('a'), {
        requestedGroupId: groupId,
        requestedWorkOrderId: '1285',
        sourceGroupId: 1,
        sourceWorkOrderId: 1285,
        sourceIdentity: 'synthetic-size-source',
        sourceTool: 'synthetic-work-order-detail',
        sourcePayload: JSON.stringify(exactCompactBoundary),
        sourceReadAt: new Date('2026-10-01T16:00:00Z'),
      }),
    ).rejects.toThrow('WORK_PAYLOAD_TOO_LARGE');

    const readOversizeId = 1286;
    await store.captureWorkOrder(context('a'), {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(readOversizeId),
      sourceGroupId: 1,
      sourceWorkOrderId: readOversizeId,
      sourceIdentity: 'synthetic-size-source',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({ original: true }),
      sourceReadAt: new Date('2026-10-01T16:01:00Z'),
    });
    await pool.query(
      `UPDATE leaf_foundation.work_order_captures SET source_payload=$4::jsonb
       WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
         AND group_id=$5 AND work_order_id=$6`,
      [
        tenantId,
        'river-a',
        'leaf-a',
        JSON.stringify(exactCompactBoundary),
        groupId,
        readOversizeId,
      ],
    );
    await expect(store.getWorkOrder(context('a'), groupId, readOversizeId)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_TOO_LARGE',
    );

    const workOrderId = 1287;
    const sharedDescription = 'x'.repeat(470_000);
    for (let index = 0; index < 9; index += 1) {
      const taskId = 2387 + index;
      const subtaskId = 9387 + index;
      const task = {
        ai_tasks_id: taskId,
        id_group: 1,
        name: `Bounded aggregate task ${index}`,
        status: 'pending',
        source_blob: sharedDescription,
      };
      const subtask = {
        ai_subtasks_id: subtaskId,
        ai_tasks_id: taskId,
        id_work_order: workOrderId,
      };
      await store.capture(context('a'), groupId, taskId, {
        sourcePayload: { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null },
        task,
        subtasks: [subtask],
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date(`2026-10-01T16:${String(index).padStart(2, '0')}:00Z`),
      });
    }
    await store.captureWorkOrder(context('a'), {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: 1,
      sourceWorkOrderId: workOrderId,
      sourceIdentity: 'synthetic-page-size-source',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({ ticket: workOrderId }),
      sourceReadAt: new Date('2026-10-01T16:10:00Z'),
    });
    await expect(
      store.getWorkOrder(context('a'), groupId, workOrderId, { limit: 10, offset: 0 }),
    ).rejects.toThrow('STORED_WORK_REFERENCES_TOO_LARGE');
    await expect(
      store.workOrderReferences(context('a'), groupId, workOrderId, { limit: 10, offset: 0 }),
    ).rejects.toThrow('STORED_WORK_REFERENCES_TOO_LARGE');
  }, 30000);

  test('reads PostgreSQL Task and Subtask references beyond the removed aggregation ceilings', async () => {
    const groupId = '1';
    const workOrderId = 1288;
    const taskId = 3_000_000;
    const subtaskId = 9_000_001;
    const captureCount = 1_001;
    const workOrderCaptureId = await store.captureWorkOrder(context('a'), {
      requestedGroupId: groupId,
      requestedWorkOrderId: String(workOrderId),
      sourceGroupId: 1,
      sourceWorkOrderId: workOrderId,
      sourceIdentity: 'synthetic-reference-cap-source',
      sourceTool: 'synthetic-work-order-detail',
      sourcePayload: JSON.stringify({
        item: { id_group: 1, id_work_order: workOrderId, ai_subtasks_id: subtaskId },
        ticket: workOrderId,
      }),
      sourceReadAt: new Date('2026-10-01T17:00:00Z'),
    });
    const taskRows = Array.from({ length: captureCount }, (_, index) => {
      const task = {
        ai_tasks_id: taskId,
        id_group: 1,
        name: `Reference history task ${index}`,
        status: 'pending',
      };
      const subtask = {
        ai_subtasks_id: subtaskId,
        ai_tasks_id: taskId,
        id_work_order: workOrderId,
      };
      return {
        capture_id: randomUUID(),
        task_id: taskId,
        task_payload: task,
        source_payload: { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null },
        source_read_at: new Date(Date.UTC(2026, 9, 1, 0, 0, index)).toISOString(),
      };
    });
    await pool.query(
      `INSERT INTO leaf_foundation.work_task_captures
        (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,name,status,
         house_id,complaint_id,task_payload,source_payload,source_payload_hash,source_tool,
         source_read_at,captured_at,completeness,subtask_count,subtasks_may_be_truncated)
       SELECT item.capture_id,$2,$3,$4,$5,item.task_id,item.task_payload->>'name',
         item.task_payload->>'status',NULL,NULL,item.task_payload,item.source_payload,NULL,
         'get_ai_task_details',item.source_read_at,clock_timestamp(),'bounded_exact_id',
         1,FALSE
       FROM jsonb_to_recordset($1::jsonb) AS item(
         capture_id uuid,task_id bigint,task_payload jsonb,source_payload jsonb,
         source_read_at timestamptz
       )`,
      [JSON.stringify(taskRows), tenantId, 'river-a', 'leaf-a', groupId],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.work_subtask_captures
        (capture_id,subtask_id,task_id,work_order_id,source_order,payload)
       SELECT task.capture_id,$1,$2,$3,0,
         jsonb_build_object('ai_subtasks_id',$1::bigint,'ai_tasks_id',$2::bigint,
           'id_work_order',$3::bigint)
       FROM leaf_foundation.work_task_captures task
       WHERE task.tenant_id=$4 AND task.river_user_id=$5 AND task.leaf_user_id=$6
         AND task.group_id=$7 AND task.task_id=$2`,
      [subtaskId, taskId, workOrderId, tenantId, 'river-a', 'leaf-a', groupId],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.work_order_subtask_references
        (work_order_capture_id,tenant_id,river_user_id,leaf_user_id,group_id,work_order_id,
         task_capture_id,subtask_id)
       SELECT $1,$2,$3,$4,$5,$6,subtask.capture_id,subtask.subtask_id
       FROM leaf_foundation.work_subtask_captures subtask
       JOIN leaf_foundation.work_task_captures task
         ON task.capture_id=subtask.capture_id
       WHERE task.tenant_id=$2 AND task.river_user_id=$3 AND task.leaf_user_id=$4
         AND task.group_id=$5 AND task.task_id=$7
         AND subtask.work_order_id=$6 AND subtask.subtask_id=$8`,
      [workOrderCaptureId, tenantId, 'river-a', 'leaf-a', groupId, workOrderId, taskId, subtaskId],
    );

    const rowCount = await pool.query(
      `SELECT COUNT(*)::int AS count FROM leaf_foundation.work_order_subtask_references
       WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4
         AND work_order_id=$5 AND work_order_capture_id=$6`,
      [tenantId, 'river-a', 'leaf-a', groupId, workOrderId, workOrderCaptureId],
    );
    expect(rowCount.rows[0].count).toBe(captureCount);
    await expect(
      store.workOrderReferences(context('a'), groupId, workOrderId, { limit: 1, offset: 0 }),
    ).resolves.toMatchObject({ page: { total: 1, hasMore: false } });
    await expect(
      store.getWorkOrder(context('a'), groupId, workOrderId, { limit: 1, offset: 0 }),
    ).resolves.toMatchObject({
      subtask_references_page: { total: 1, hasMore: false },
      subtask_references: [
        { task_id: taskId, subtask_id: subtaskId, payload_integrity: 'unverified_legacy' },
      ],
    });
  }, 60000);

  test('versions changed source once and deduplicates matching refreshes within each scope', async () => {
    const taskId = 2_000_000_000_000 + Date.now();
    const firstTask = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Versioned source fixture',
      status: 'pending',
      source_content: 'original source',
    };
    const firstSubtask = {
      ai_subtasks_id: taskId + 100,
      ai_tasks_id: taskId,
      id_work_order: 1142,
      action: 'Inspect source',
    };
    const firstInput = {
      sourcePayload: {
        ai_tasks: firstTask,
        ai_subtasks: [firstSubtask],
        assigned_admin: { id_user: 27 },
      },
      task: firstTask,
      subtasks: [firstSubtask],
      sourceTool: 'get_ai_task_details' as const,
      sourceReadAt: new Date('2026-09-30T08:00:00Z'),
    };
    const firstCaptureId = await store.capture(context('a'), '1', taskId, firstInput);
    const firstProvenance = await pool.query(
      `SELECT source_read_at,captured_at FROM leaf_foundation.work_task_captures
       WHERE capture_id=$1`,
      [firstCaptureId],
    );

    const concurrentIds = await Promise.all(
      Array.from({ length: 5 }, (_, index) => {
        const reorderedTask = {
          source_content: firstTask.source_content,
          status: firstTask.status,
          name: firstTask.name,
          id_group: firstTask.id_group,
          ai_tasks_id: firstTask.ai_tasks_id,
        };
        const reorderedSubtask = {
          action: firstSubtask.action,
          id_work_order: firstSubtask.id_work_order,
          ai_tasks_id: firstSubtask.ai_tasks_id,
          ai_subtasks_id: firstSubtask.ai_subtasks_id,
        };
        return store.capture(context('a'), '1', taskId, {
          sourcePayload: {
            assigned_admin: { id_user: 27 },
            ai_subtasks: [reorderedSubtask],
            ai_tasks: reorderedTask,
          },
          task: reorderedTask,
          subtasks: [reorderedSubtask],
          sourceTool: 'get_ai_task_details',
          sourceReadAt: new Date(Date.UTC(2026, 8, 30, 9, index)),
        });
      }),
    );
    expect(concurrentIds).toEqual(Array.from({ length: 5 }, () => firstCaptureId));
    await store.capture(context('a'), '1', taskId, {
      ...firstInput,
      sourceReadAt: new Date('2026-09-30T08:30:00Z'),
    });

    const duplicateState = await pool.query(
      `SELECT source_read_at,captured_at,source_payload,source_payload_hash
       FROM leaf_foundation.work_task_captures WHERE capture_id=$1`,
      [firstCaptureId],
    );
    expect(duplicateState.rows[0]).toMatchObject({
      source_read_at: new Date('2026-09-30T09:04:00Z'),
      captured_at: firstProvenance.rows[0].captured_at,
      source_payload: firstInput.sourcePayload,
    });
    expect(duplicateState.rows[0].source_payload_hash).toMatch(/^[a-f0-9]{64}$/);

    const changedTask = { ...firstTask, status: 'in_progress', source_content: 'changed source' };
    const changedSubtask = { ...firstSubtask, action: 'Repair source' };
    const changedCaptureId = await store.capture(context('a'), '1', taskId, {
      sourcePayload: {
        ai_tasks: changedTask,
        ai_subtasks: [changedSubtask],
        assigned_admin: { id_user: 28 },
      },
      task: changedTask,
      subtasks: [changedSubtask],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-09-30T10:00:00Z'),
    });
    expect(changedCaptureId).not.toBe(firstCaptureId);

    const otherAccountId = await store.capture(context('b'), '1', taskId, firstInput);
    const otherGroupTask = { ...firstTask, id_group: 2 };
    const otherGroupId = await store.capture(context('a'), '2', taskId, {
      ...firstInput,
      task: otherGroupTask,
      sourcePayload: {
        ...firstInput.sourcePayload,
        ai_tasks: otherGroupTask,
      },
    });
    expect(new Set([firstCaptureId, changedCaptureId, otherAccountId, otherGroupId]).size).toBe(4);

    const versions = await pool.query(
      `SELECT capture_id,source_payload FROM leaf_foundation.work_task_captures
       WHERE tenant_id=$1 AND river_user_id='river-a' AND group_id='1' AND task_id=$2
       ORDER BY captured_at,capture_id`,
      [tenantId, taskId],
    );
    expect(versions.rows).toEqual([
      { capture_id: firstCaptureId, source_payload: firstInput.sourcePayload },
      {
        capture_id: changedCaptureId,
        source_payload: {
          ai_tasks: changedTask,
          ai_subtasks: [changedSubtask],
          assigned_admin: { id_user: 28 },
        },
      },
    ]);
    const subtaskVersions = await pool.query(
      `SELECT count(*)::int AS count FROM leaf_foundation.work_subtask_captures
       WHERE subtask_id=$1 AND capture_id IN ($2,$3)`,
      [firstSubtask.ai_subtasks_id, firstCaptureId, changedCaptureId],
    );
    expect(subtaskVersions.rows[0].count).toBe(2);
  });

  test('latest source read wins even when an older read is committed later', async () => {
    const newer = { ai_tasks_id: 2063, id_group: 1, name: 'Newer source', status: 'inprogress' };
    const older = { ...newer, name: 'Older source', status: 'pending' };
    const newerSubtask = {
      ai_subtasks_id: 9063,
      ai_tasks_id: 2063,
      id_work_order: 1163,
      action: 'Current source subtask',
    };
    const olderSubtask = {
      ai_subtasks_id: 9064,
      ai_tasks_id: 2063,
      id_work_order: 1164,
      action: 'Stale source subtask',
    };
    for (const [task, subtasks, sourceReadAt] of [
      [newer, [newerSubtask], new Date('2026-09-30T09:00:00Z')],
      [older, [olderSubtask], new Date('2026-09-30T08:00:00Z')],
    ] as const) {
      await store.capture(context('a'), '1', 2063, {
        sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: null },
        task,
        subtasks,
        sourceTool: 'get_ai_task_details',
        sourceReadAt,
      });
    }
    const result = await store.search(context('a'), { groupId: '1', query: '2063' });
    expect(result.tasks).toHaveLength(1);
    expect(result.page).toEqual({ unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false });
    expect(result.tasks[0]).toMatchObject({ name: 'Newer source', status: 'inprogress' });
    await expect(store.getTask(context('a'), '1', 2063)).resolves.toMatchObject({
      name: 'Newer source',
      task_payload: newer,
      source_payload: { ai_tasks: newer, ai_subtasks: [newerSubtask] },
      subtasks: [{ subtask_id: 9063, work_order_id: 1163, payload: newerSubtask }],
    });
  });

  test('releases an abandoned Group sync run after its checkpoint lease expires', async () => {
    const abandonedRunId = await store.startGroupSyncRun(context('a'), '1', {
      sourceTool: 'list_tasks',
      sourceContract: 'leaf-task-registry-v1',
    });
    await pool.query(
      `UPDATE leaf_foundation.work_group_sync_runs
       SET updated_at=clock_timestamp() - INTERVAL '31 minutes'
       WHERE run_id=$1`,
      [abandonedRunId],
    );

    const replacementRunId = await store.startGroupSyncRun(context('a'), '1', {
      sourceTool: 'list_tasks',
      sourceContract: 'leaf-task-registry-v1',
    });
    const abandoned = await pool.query(
      `SELECT status,last_error_code,finished_at
       FROM leaf_foundation.work_group_sync_runs WHERE run_id=$1`,
      [abandonedRunId],
    );
    expect(abandoned.rows[0]).toMatchObject({
      status: 'failed',
      last_error_code: 'SYNC_RUN_ABANDONED',
    });
    expect(abandoned.rows[0].finished_at).toBeInstanceOf(Date);
    await expect(store.finishGroupSyncRun(context('a'), '1', replacementRunId)).resolves.toBe(
      'failed',
    );
  });

  test('returns Subtasks in workflow order with response order as a stable fallback', async () => {
    const taskId = 2072;
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Subtask ordering fixture',
      status: 'pending',
    };
    const subtasks = [
      { ai_subtasks_id: 9081, ai_tasks_id: taskId, step_index: 2, action: 'Step two, first row' },
      { ai_subtasks_id: 9082, ai_tasks_id: taskId, step_index: 1, action: 'Step one' },
      { ai_subtasks_id: 9083, ai_tasks_id: taskId, action: 'No step index' },
      { ai_subtasks_id: 9084, ai_tasks_id: taskId, step_index: 2, action: 'Step two, second row' },
    ];
    await store.capture(context('a'), '1', taskId, {
      sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: null },
      task,
      subtasks,
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-09-30T00:00:00Z'),
    });

    const result = await store.getTask(context('a'), '1', taskId);
    expect(
      (result as { subtasks: { subtask_id: number; source_order: number }[] }).subtasks.map(
        ({ subtask_id, source_order }) => ({ subtask_id, source_order }),
      ),
    ).toEqual([
      { subtask_id: 9082, source_order: 1 },
      { subtask_id: 9081, source_order: 0 },
      { subtask_id: 9084, source_order: 3 },
      { subtask_id: 9083, source_order: 2 },
    ]);
  });

  test('reads an exact captured Task beyond the first list page', async () => {
    const baseTaskId = 2_000_000_000_000 + Date.now();
    const firstTaskId = baseTaskId;
    const firstSubtask = {
      ai_subtasks_id: firstTaskId + 100,
      ai_tasks_id: firstTaskId,
      id_work_order: firstTaskId + 200,
      action: 'Captured child detail outside list page',
    };
    for (let index = 0; index < 30; index += 1) {
      const taskId = baseTaskId + index;
      const task = {
        ai_tasks_id: taskId,
        id_group: 1,
        name: `Exact page-boundary Task ${index}`,
        status: 'pending',
        source_content: `Original captured body ${index}`,
      };
      const subtasks = index === 0 ? [firstSubtask] : [];
      await store.capture(context('a'), '1', taskId, {
        sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: { id_user: 27 } },
        task,
        subtasks,
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date(Date.UTC(2025, 0, 1) + index * 1000),
      });
    }

    const page = await store.search(context('a'), {
      groupId: '1',
      query: 'Exact page-boundary Task',
      limit: 25,
    });
    expect(page.tasks).toHaveLength(25);
    expect(page.page).toEqual({ unit: 'tasks', limit: 25, offset: 0, total: 30, hasMore: true });
    expect(page.tasks.some((entry) => entry.task_id === firstTaskId)).toBe(false);

    await expect(store.getTask(context('a'), '1', firstTaskId)).resolves.toMatchObject({
      task_id: firstTaskId,
      task_payload: {
        ai_tasks_id: firstTaskId,
        source_content: 'Original captured body 0',
      },
      source_payload: { assigned_admin: { id_user: 27 } },
      subtasks: [
        {
          subtask_id: firstTaskId + 100,
          work_order_id: firstTaskId + 200,
          payload: firstSubtask,
        },
      ],
    });
  });

  test('persists explicit Task-chat links and pages reverse lookup without changing Task source', async () => {
    const taskId = 2_000_000_000_000 + Date.now();
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Synthetic linked Task',
      status: 'pending',
      source_content: 'Original captured LEAF Task source',
    };
    const captureId = await store.capture(context('a'), '1', taskId, {
      sourcePayload: { ai_tasks: task, ai_subtasks: [], assigned_admin: null },
      task,
      subtasks: [],
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-09-30T00:00:00Z'),
    });
    const owner = context('a');
    const oldestConversationId = randomUUID();
    const middleConversationId = randomUUID();
    const newestConversationId = randomUUID();
    const exactTaskConversations = [
      [oldestConversationId, new Date('2026-09-30T00:00:00Z')],
      [middleConversationId, new Date('2026-09-30T00:01:00Z')],
      [newestConversationId, new Date('2026-09-30T00:02:00Z')],
    ] as const;
    for (const [conversationId] of exactTaskConversations) {
      await store.linkConversationTask(owner, conversationId, '1', taskId);
    }
    await store.linkConversationTask(owner, newestConversationId, '1', taskId);
    for (const [conversationId, linkedAt] of exactTaskConversations) {
      await pool.query(
        `UPDATE leaf_foundation.work_conversation_links SET linked_at=$1
         WHERE tenant_id=$2 AND river_user_id=$3 AND leaf_user_id=$4
           AND conversation_id=$5 AND group_id=$6 AND task_id=$7`,
        [
          linkedAt,
          owner.tenantId,
          owner.riverUserId,
          owner.leafUserId,
          conversationId,
          '1',
          taskId,
        ],
      );
    }

    const firstPage = await store.conversationsForTask(owner, '1', taskId, {
      limit: 2,
      offset: 0,
    });
    expect(firstPage.page).toEqual({
      unit: 'conversations',
      limit: 2,
      offset: 0,
      total: 3,
      hasMore: true,
    });
    expect(firstPage.conversations).toEqual([
      { conversation_id: newestConversationId, linked_at: '2026-09-30T00:02:00.000Z' },
      { conversation_id: middleConversationId, linked_at: '2026-09-30T00:01:00.000Z' },
    ]);
    const secondPage = await store.conversationsForTask(owner, '1', taskId, {
      limit: 2,
      offset: 2,
    });
    expect(secondPage.page).toEqual({
      unit: 'conversations',
      limit: 2,
      offset: 2,
      total: 3,
      hasMore: false,
    });
    expect(secondPage.conversations).toEqual([
      { conversation_id: oldestConversationId, linked_at: '2026-09-30T00:00:00.000Z' },
    ]);

    const related = await store.relatedForConversation(owner, newestConversationId, ['1']);
    expect(related).toHaveLength(1);
    expect(related[0]).toMatchObject({ task_id: taskId, group_id: '1', name: task.name });
    expect(await store.relatedForConversation(owner, newestConversationId, ['2'])).toEqual([]);
    expect(await store.relatedForConversation(context('b'), newestConversationId, ['1'])).toEqual(
      [],
    );
    expect(await store.relatedForConversation(owner, randomUUID(), ['1'])).toEqual([]);

    const sourceBeforeUnlink = await pool.query(
      `SELECT task_payload,source_payload,source_payload_hash
       FROM leaf_foundation.work_task_captures WHERE capture_id=$1`,
      [captureId],
    );
    await store.unlinkConversationTask(owner, middleConversationId, '1', taskId);
    expect(await store.relatedForConversation(owner, middleConversationId, ['1'])).toEqual([]);
    expect(await store.relatedForConversation(owner, newestConversationId, ['1'])).toHaveLength(1);
    const sourceAfterUnlink = await pool.query(
      `SELECT task_payload,source_payload,source_payload_hash
       FROM leaf_foundation.work_task_captures WHERE capture_id=$1`,
      [captureId],
    );
    expect(sourceAfterUnlink.rows).toEqual(sourceBeforeUnlink.rows);
    await expect(store.conversationsForTask(owner, '1', taskId)).resolves.toMatchObject({
      page: { total: 2, hasMore: false },
      conversations: [
        { conversation_id: newestConversationId },
        { conversation_id: oldestConversationId },
      ],
    });

    const missingTaskId = taskId + 1;
    const unauthorizedConversationId = randomUUID();
    await expect(
      store.linkConversationTask(owner, unauthorizedConversationId, '1', missingTaskId),
    ).rejects.toThrow('WORK_CAPTURE_NOT_FOUND');
    const rejectedLink = await pool.query(
      `SELECT count(*)::int AS count FROM leaf_foundation.work_conversation_links
       WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3
         AND conversation_id=$4 AND group_id='1' AND task_id=$5`,
      [
        owner.tenantId,
        owner.riverUserId,
        owner.leafUserId,
        unauthorizedConversationId,
        missingTaskId,
      ],
    );
    expect(rejectedLink.rows[0].count).toBe(0);
    await pool.query(
      `INSERT INTO leaf_foundation.work_conversation_links
       (tenant_id,river_user_id,leaf_user_id,conversation_id,group_id,task_id)
       VALUES ($1,$2,$3,$4,'1',$5)`,
      [owner.tenantId, owner.riverUserId, owner.leafUserId, randomUUID(), missingTaskId],
    );
    await expect(store.conversationsForTask(owner, '1', missingTaskId)).resolves.toMatchObject({
      page: { total: 0, hasMore: false },
      conversations: [],
    });
  });

  test('isolates Task-to-chat reverse lookup by tenant, RiverChat user, LEAF user, Group, and Task', async () => {
    const owner = context('a');
    const taskId = 2_000_000_000_000 + Date.now();
    const otherTaskId = taskId + 1;
    const missingTaskId = taskId + 2;
    const captureTask = async (
      taskOwner: AuthContext,
      groupId: string,
      id: number,
      name: string,
    ) => {
      const task = {
        ai_tasks_id: id,
        id_group: Number(groupId),
        name,
        status: 'pending',
        source_content: `${name} source`,
      };
      await store.capture(taskOwner, groupId, id, {
        sourcePayload: { ai_tasks: task, ai_subtasks: [], assigned_admin: null },
        task,
        subtasks: [],
        sourceTool: 'get_ai_task_details',
        sourceReadAt: new Date('2026-10-02T00:00:00Z'),
      });
    };
    const linkTask = async (taskOwner: AuthContext, groupId: string, id: number, name: string) => {
      await captureTask(taskOwner, groupId, id, name);
      const conversationId = randomUUID();
      await store.linkConversationTask(taskOwner, conversationId, groupId, id);
      return conversationId;
    };

    const baseConversationId = await linkTask(owner, '1', taskId, 'Base identity Task');

    const otherTenantContext = context('a', otherTenantId);
    await foundation.bindSession(otherTenantContext, identity('a'), new Date('2027-01-01'));
    const otherTenantRefresh = await foundation.refresh(otherTenantContext, 'login', {
      requestId: randomUUID(),
    });
    expect(otherTenantRefresh.success).toBe(true);
    const otherTenantConversationId = await linkTask(
      otherTenantContext,
      '1',
      taskId,
      'Other tenant Task',
    );

    const otherRiverContext: AuthContext = {
      ...owner,
      riverUserId: `river-other-${randomUUID()}`,
      leafUserId: `leaf-other-river-${randomUUID()}`,
      sessionId: `session-other-${randomUUID()}`,
    };
    await foundation.bindSession(
      otherRiverContext,
      {
        ...identity('other-river'),
        leafUserId: otherRiverContext.leafUserId,
      },
      new Date('2027-01-01'),
    );
    const otherRiverRefresh = await foundation.refresh(otherRiverContext, 'login', {
      requestId: randomUUID(),
    });
    expect(otherRiverRefresh.success).toBe(true);
    const otherRiverConversationId = await linkTask(
      otherRiverContext,
      '1',
      taskId,
      'Other RiverChat user Task',
    );

    const otherGroupConversationId = await linkTask(owner, '2', taskId, 'Other Group Task');
    const otherTaskConversationId = await linkTask(owner, '1', otherTaskId, 'Other Task');

    const otherLeafConversationId = randomUUID();
    const otherLeafCaptureId = randomUUID();
    const otherLeafTask = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Other LEAF user Task',
      status: 'pending',
      source_content: 'Other LEAF user source',
    };
    await pool.query(
      `INSERT INTO leaf_foundation.work_task_captures
       (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,name,status,
        task_payload,source_payload,source_tool,source_read_at,completeness,subtask_count,
        subtasks_may_be_truncated)
       VALUES ($1,$2,$3,'leaf-other','1',$4,$5,$6,$7::jsonb,$8::jsonb,
        'get_ai_task_details',$9,'bounded_exact_id',0,false)`,
      [
        otherLeafCaptureId,
        owner.tenantId,
        owner.riverUserId,
        taskId,
        otherLeafTask.name,
        otherLeafTask.status,
        JSON.stringify(otherLeafTask),
        JSON.stringify({ ai_tasks: otherLeafTask, ai_subtasks: [], assigned_admin: null }),
        new Date('2026-10-02T00:00:00Z'),
      ],
    );
    await pool.query(
      `INSERT INTO leaf_foundation.work_conversation_links
       (tenant_id,river_user_id,leaf_user_id,conversation_id,group_id,task_id)
       VALUES ($1,$2,'leaf-other',$3,'1',$4)`,
      [owner.tenantId, owner.riverUserId, otherLeafConversationId, taskId],
    );

    const missingCaptureConversationId = randomUUID();
    await pool.query(
      `INSERT INTO leaf_foundation.work_conversation_links
       (tenant_id,river_user_id,leaf_user_id,conversation_id,group_id,task_id)
       VALUES ($1,$2,$3,$4,'1',$5)`,
      [
        owner.tenantId,
        owner.riverUserId,
        owner.leafUserId,
        missingCaptureConversationId,
        missingTaskId,
      ],
    );

    const basePage = await store.conversationsForTask(owner, '1', taskId);
    expect(basePage).toMatchObject({
      page: { total: 1, hasMore: false },
      conversations: [{ conversation_id: baseConversationId }],
    });
    await expect(
      store.conversationsForTask(otherTenantContext, '1', taskId),
    ).resolves.toMatchObject({ conversations: [{ conversation_id: otherTenantConversationId }] });
    await expect(store.conversationsForTask(otherRiverContext, '1', taskId)).resolves.toMatchObject(
      { conversations: [{ conversation_id: otherRiverConversationId }] },
    );
    await expect(store.conversationsForTask(owner, '2', taskId)).resolves.toMatchObject({
      conversations: [{ conversation_id: otherGroupConversationId }],
    });
    await expect(store.conversationsForTask(owner, '1', otherTaskId)).resolves.toMatchObject({
      conversations: [{ conversation_id: otherTaskConversationId }],
    });
    await expect(store.conversationsForTask(owner, '1', missingTaskId)).resolves.toMatchObject({
      page: { total: 0, hasMore: false },
      conversations: [],
    });
  });

  test('labels pre-migration captures without top-level payload as incomplete', async () => {
    const legacy = { ai_tasks_id: 2064, id_group: 1, name: 'Legacy synthetic', status: 'pending' };
    const legacyCaptureId = randomUUID();
    await pool.query(
      `INSERT INTO leaf_foundation.work_task_captures
      (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,name,status,
       task_payload,source_tool,source_read_at,completeness,subtask_count,subtasks_may_be_truncated)
      VALUES ($1,$2,$3,$4,'1',2064,$5,'pending',$6::jsonb,'get_ai_task_details',$7,
        'bounded_exact_id',0,false)`,
      [
        legacyCaptureId,
        tenantId,
        'river-a',
        'leaf-a',
        legacy.name,
        JSON.stringify(legacy),
        new Date('2026-09-30T00:00:00Z'),
      ],
    );
    await store.bootstrap();
    const preserved = await pool.query(
      `SELECT capture_id,source_payload,source_payload_hash
       FROM leaf_foundation.work_task_captures WHERE capture_id=$1`,
      [legacyCaptureId],
    );
    const result = await store.search(context('a'), { groupId: '1', query: '2064' });
    expect(preserved.rows).toEqual([
      { capture_id: legacyCaptureId, source_payload: null, source_payload_hash: null },
    ]);
    expect(result.tasks).toHaveLength(1);
    expect(result.tasks[0]).toMatchObject({
      completeness: 'legacy_incomplete_source',
      source_payload: null,
    });
  });

  test('backfills legacy Subtask order, unknown completeness, and zero Work Order values', async () => {
    const captureId = randomUUID();
    const taskId = 2071;
    const subtasks = [
      { ai_subtasks_id: 9071, ai_tasks_id: taskId, id_work_order: 0 },
      { ai_subtasks_id: 9072, ai_tasks_id: taskId, id_work_order: 1142 },
    ];
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Legacy projection fixture',
      status: 'pending',
    };
    await pool.query(
      `INSERT INTO leaf_foundation.work_task_captures
      (capture_id,tenant_id,river_user_id,leaf_user_id,group_id,task_id,name,status,
       task_payload,source_payload,source_tool,source_read_at,completeness,subtask_count,
       subtasks_may_be_truncated)
      VALUES ($1,$2,'river-a','leaf-a','1',$3,$4,'pending',$5::jsonb,$6::jsonb,
       'get_ai_task_details',$7,'bounded_exact_id',2,false)`,
      [
        captureId,
        tenantId,
        taskId,
        task.name,
        JSON.stringify(task),
        JSON.stringify({ ai_tasks: task, ai_subtasks: subtasks, assigned_admin: null }),
        new Date('2026-09-30T00:00:00Z'),
      ],
    );
    for (const subtask of subtasks) {
      await pool.query(
        `INSERT INTO leaf_foundation.work_subtask_captures
        (capture_id,subtask_id,task_id,work_order_id,source_order,payload)
        VALUES ($1,$2,$3,$4,NULL,$5::jsonb)`,
        [
          captureId,
          subtask.ai_subtasks_id,
          taskId,
          subtask.id_work_order === 0 ? null : subtask.id_work_order,
          JSON.stringify(subtask),
        ],
      );
    }

    await store.bootstrap();
    const migratedTask = await pool.query(
      `SELECT subtasks_may_be_truncated FROM leaf_foundation.work_task_captures
       WHERE capture_id=$1`,
      [captureId],
    );
    const migratedSubtasks = await pool.query(
      `SELECT subtask_id,work_order_id,source_order
       FROM leaf_foundation.work_subtask_captures WHERE capture_id=$1 ORDER BY source_order`,
      [captureId],
    );

    expect(migratedTask.rows[0]).toEqual({ subtasks_may_be_truncated: true });
    expect(migratedSubtasks.rows).toEqual([
      { subtask_id: '9071', work_order_id: '0', source_order: 0 },
      { subtask_id: '9072', work_order_id: '1142', source_order: 1 },
    ]);
  });

  test('adds the snapshot hash column and versions a legacy capture without a trusted hash', async () => {
    const taskId = 2_000_000_000_000 + Date.now();
    const task = {
      ai_tasks_id: taskId,
      id_group: 1,
      name: 'Legacy schema versioning check',
      status: 'pending',
    };
    const subtask = { ai_subtasks_id: taskId + 100, ai_tasks_id: taskId, id_work_order: 1142 };
    const input = {
      sourcePayload: { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null },
      task,
      subtasks: [subtask],
      sourceTool: 'get_ai_task_details' as const,
      sourceReadAt: new Date('2026-09-30T11:00:00Z'),
    };
    const captureId = await store.capture(context('a'), '1', taskId, input);

    await pool.query(
      'ALTER TABLE leaf_foundation.work_task_captures DROP COLUMN source_payload_hash',
    );
    try {
      await store.bootstrap();
      const column = await pool.query(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema='leaf_foundation' AND table_name='work_task_captures'
           AND column_name='source_payload_hash'`,
      );
      expect(column.rows).toHaveLength(1);
      const legacyRow = await pool.query(
        `SELECT source_payload,source_payload_hash FROM leaf_foundation.work_task_captures
         WHERE tenant_id=$1 AND river_user_id=$2 AND group_id='1' AND task_id=$3`,
        [tenantId, 'river-a', taskId],
      );
      expect(legacyRow.rows).toEqual([
        { source_payload: input.sourcePayload, source_payload_hash: null },
      ]);

      const refreshedCaptureId = await store.capture(context('a'), '1', taskId, {
        ...input,
        sourceReadAt: new Date('2026-09-30T12:00:00Z'),
      });
      expect(refreshedCaptureId).not.toBe(captureId);
      const upgradedRow = await pool.query(
        `SELECT source_payload_hash FROM leaf_foundation.work_task_captures WHERE capture_id=$1`,
        [refreshedCaptureId],
      );
      expect(upgradedRow.rows[0].source_payload_hash).toMatch(/^[a-f0-9]{64}$/);
    } finally {
      await store.bootstrap();
    }
  });
});
