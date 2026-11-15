import { createHash } from 'node:crypto';
import { Pool } from 'pg';
import type { LeafWorkOrderMcpReader } from './work-order-mcp-reader';
import type { LeafWorkClient } from './client';
import { LeafFoundation } from '../foundation/service';
import { accessFixture } from '../foundation/fixtures';
import { LeafSystemWorkSync } from './system-sync';

const integration = process.env.LEAF_WORK_PG_TEST === '1' ? describe : describe.skip;

integration('legacy work snapshot migration', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: Number(process.env.LEAF_WORK_PG_PORT ?? '55439'),
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 3,
  });

  afterAll(async () => pool.end());

  it('requires a successful source sync before old snapshots establish relationships', async () => {
    const check = await pool.query('SELECT current_database() AS name');
    if (check.rows[0].name !== 'leaf_foundation_test') throw new Error('TEST_DATABASE_REQUIRED');
    const foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: async (userId, groupId) => accessFixture(userId, groupId) },
    });
    await foundation.bootstrap();
    await pool.query(`CREATE TABLE leaf_foundation.work_system_tasks (
      tenant_id text NOT NULL, group_id text NOT NULL, task_id bigint NOT NULL,
      name text NOT NULL, status text NOT NULL, house_id bigint, entry_date date,
      source_json text NOT NULL, source_hash text NOT NULL, source_read_at timestamptz NOT NULL,
      active boolean NOT NULL DEFAULT true, last_seen_run uuid,
      PRIMARY KEY (tenant_id,group_id,task_id))`);
    const task = { ai_tasks_id: 2032, id_group: 764, name: 'Synthetic task', status: 'pending' };
    const subtask = {
      ai_subtasks_id: 9300,
      ai_tasks_id: 2032,
      id_work_order: 1110,
      status: 'pending',
    };
    const payload = { ai_tasks: task, ai_subtasks: [subtask], assigned_admin: null };
    const json = JSON.stringify(payload);
    await pool.query(
      `INSERT INTO leaf_foundation.work_system_tasks
       (tenant_id,group_id,task_id,name,status,source_json,source_hash,source_read_at)
       VALUES ('migration-test','764',2032,$1,'pending',$2,$3,now())`,
      [task.name, json, createHash('sha256').update(json).digest('hex')],
    );
    await pool.query(`INSERT INTO leaf_foundation.identities
      (tenant_id,river_user_id,leaf_user_id,email,name,verified_at)
      VALUES ('migration-test','synthetic','synthetic','synthetic@example.test','Synthetic',now())`);
    await pool.query(`INSERT INTO leaf_foundation.memberships
      (tenant_id,river_user_id,group_id,name,roles,verified_at)
      VALUES ('migration-test','synthetic','764','Synthetic','[]',now())`);

    let sourceAvailable = false;
    const client = {
      listTaskIds: async () => ({
        ids: [2032],
        total: 1,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'test',
      }),
      getTask: async () => {
        if (!sourceAvailable) throw new Error('synthetic source unavailable');
        return {
          sourcePayload: payload,
          task,
          subtasks: [subtask],
          subtasksComplete: true,
          sourceReadAt: new Date(),
        };
      },
    } as unknown as LeafWorkClient;
    const orderPayload = JSON.stringify({
      item: {
        id_group: 764,
        id_work_order: 1110,
        ai_subtasks_id: 9300,
        title: 'Synthetic order',
        content: '',
        status: 'pending',
        entry_date: '2026-11-10',
      },
    });
    const orders = {
      listIds: async () => ({
        ids: [1110],
        total: 1,
        hasMore: false,
        nextCursor: null,
        snapshotAt: 'test',
      }),
      readExactForSystem: async () => ({
        requestedGroupId: '764',
        requestedWorkOrderId: '1110',
        sourceGroupId: 764,
        sourceWorkOrderId: 1110,
        sourceTool: 'get_work_orders',
        sourcePayload: orderPayload,
        sourceReadAt: new Date(),
      }),
      readAssigneesForSystem: async () => ({
        assignees: [],
        sourcePayload: JSON.stringify({ data: { id_work_order: 1110, assignees: [] } }),
        sourceReadAt: new Date(),
      }),
    } as unknown as LeafWorkOrderMcpReader;
    const sync = new LeafSystemWorkSync(pool, 'migration-test', client, orders);
    await sync.bootstrap();
    await sync.bootstrap(); // A service restart must leave the migrated schema usable.
    expect(await sync.tasksForWorkOrder('764', 1110, 25, 0)).toMatchObject({
      sourceCompleteness: 'not_established',
      tasks: [],
    });
    expect(await sync.syncGroup('764')).toBe('partial');
    const retained = await pool.query(
      `SELECT source_json, subtasks_normalized FROM leaf_foundation.work_system_tasks
       WHERE tenant_id='migration-test' AND group_id='764' AND task_id=2032`,
    );
    expect(retained.rows).toEqual([{ source_json: json, subtasks_normalized: false }]);
    expect(await sync.tasksForWorkOrder('764', 1110, 25, 0)).toMatchObject({
      sourceCompleteness: 'not_established',
      tasks: [],
    });
    sourceAvailable = true;
    expect(await sync.syncGroup('764')).toBe('completed');
    expect(await sync.tasksForWorkOrder('764', 1110, 25, 0)).toMatchObject({
      sourceCompleteness: 'complete',
      tasks: [expect.objectContaining({ taskId: 2032, sourcePayload: payload })],
    });
  });
});
