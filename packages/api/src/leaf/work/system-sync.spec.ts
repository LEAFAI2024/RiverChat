import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import type { LeafWorkOrderMcpReader } from './work-order-mcp-reader';
import type { LeafWorkClient } from './client';
import { LeafSystemWorkSync, sourceDate } from './system-sync';

function fixture(taskGroup = 764) {
  const queries: { sql: string; values?: unknown[] }[] = [];
  const query = jest.fn(async (sql: string, values?: unknown[]) => {
    queries.push({ sql, values });
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: true }], rowCount: 1 };
    if (sql.includes('FROM leaf_foundation.memberships') && sql.includes('LIMIT 1'))
      return { rows: [{ '?column?': 1 }], rowCount: 1 };
    if (sql.includes('pg_advisory_unlock'))
      return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    return { rows: [], rowCount: 1 };
  });
  const pool = {
    query,
    connect: jest.fn(async () => ({ query, release: jest.fn() })),
  } as unknown as Pool;
  const task = {
    ai_tasks_id: 2032,
    id_group: taskGroup,
    name: 'Work Permit Application',
    status: 'pending',
    id_house: 160016,
    entry_date: '2026-10-15 09:00:00',
  };
  const client = {
    listTaskIds: jest.fn().mockResolvedValue({
      ids: [2032],
      total: 1,
      hasMore: false,
      nextCursor: null,
      snapshotAt: 'tasks-v1',
    }),
    getTask: jest.fn().mockResolvedValue({
      sourcePayload: { ai_tasks: task, ai_subtasks: [], assigned_admin: null },
      task,
      subtasks: [],
      subtasksComplete: true,
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-15T09:00:00Z'),
    }),
  } as unknown as LeafWorkClient;
  const orders = {
    listIds: jest.fn().mockResolvedValue({
      ids: [1110],
      total: 1,
      hasMore: false,
      nextCursor: null,
      snapshotAt: 'orders-v1',
    }),
    readExactForSystem: jest.fn().mockResolvedValue({
      requestedGroupId: '764',
      requestedWorkOrderId: '1110',
      sourceGroupId: 764,
      sourceWorkOrderId: 1110,
      sourceTool: 'get_work_orders',
      sourcePayload: JSON.stringify({
        item: {
          id_group: 764,
          id_work_order: 1110,
          title: 'Inspection',
          content: 'Inspect unit',
          status: 'pending',
          entry_date: '2026-10-15 09:00:00',
        },
      }),
      sourceReadAt: new Date('2026-10-15T09:00:00Z'),
    }),
    readAssigneesForSystem: jest.fn().mockResolvedValue({
      assignees: [{ assignmentId: 1, userId: 27, name: 'Current user' }],
      sourcePayload: JSON.stringify({
        status: 'success',
        status_code: 200,
        data: {
          id_work_order: 1110,
          include_deleted: false,
          assignees: [
            {
              id_feedback_assignee: 1,
              id_user: 27,
              name: 'Current user',
              state: 'active',
              reassigned: 0,
              id_group: 764,
            },
          ],
        },
      }),
      sourceReadAt: new Date('2026-10-15T09:00:00Z'),
    }),
  } as unknown as LeafWorkOrderMcpReader;
  return {
    sync: new LeafSystemWorkSync(pool, 'tenant', client, orders),
    queries,
    client,
    orders,
  };
}

describe('system-owned work sync', () => {
  it('schedules the least-recently attempted Groups first to avoid retry starvation', async () => {
    const { sync, queries } = fixture();
    await expect(sync.dueGroups()).resolves.toEqual([]);
    const query = queries.find(({ sql }) => sql.includes('SELECT group_id FROM ('))?.sql;
    expect(query).toContain('MAX(r.started_at)');
    expect(query).toContain('GROUP BY m.tenant_id,m.group_id');
    expect(query).toContain('ORDER BY latest_started_at NULLS FIRST, group_id');
  });

  it('reports the latest attempt separately from the last successful sync', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          last_attempt_status: 'failed',
          last_attempt_at: new Date('2026-10-19T01:00:00.000Z'),
          last_completed_at: new Date('2026-10-18T17:34:00.000Z'),
        },
      ],
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );

    await expect(sync.syncStatus('764')).resolves.toEqual({
      lastAttemptStatus: 'failed',
      lastAttemptAt: '2026-10-19T01:00:00.000Z',
      lastCompletedAt: '2026-10-18T17:34:00.000Z',
    });
    expect(query.mock.calls[0]?.[1]).toEqual(['tenant', '764']);
  });

  it('rejects an invalid persisted sync status instead of inventing freshness', async () => {
    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          last_attempt_status: 'unknown',
          last_attempt_at: new Date('2026-10-19T01:00:00.000Z'),
          last_completed_at: null,
        },
      ],
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );

    await expect(sync.syncStatus('764')).rejects.toMatchObject({
      code: 'INVALID_STORED_WORK',
    });
  });

  it('exports only Group-scoped verified records for SQL and reports completeness', async () => {
    const source = JSON.stringify({
      ai_tasks: { ai_tasks_id: 2032, id_group: 764, description: 'Water leak' },
      ai_subtasks: [],
    });
    const hash = createHash('sha256').update(source).digest('hex');
    const query = jest.fn(async (sql: string, values?: unknown[]) => {
      if (
        sql.includes('FROM leaf_foundation.work_system_tasks') &&
        sql.includes('SELECT task_id::text AS id') &&
        sql.includes('source_json,source_hash')
      ) {
        expect(values).toEqual(['tenant', '764']);
        expect(sql).toContain('active=true');
        return {
          rows: [
            {
              id: '2032',
              entry_date: '2026-10-15',
              title: 'Leak',
              status: 'pending',
              source_read_at: new Date('2026-10-16T00:00:00Z'),
              source_json: source,
              source_hash: hash,
              subtasks_normalized: true,
            },
          ],
        };
      }
      if (sql.includes('FROM leaf_foundation.work_system_subtasks')) return { rows: [] };
      return {
        rows: [
          {
            status: 'completed',
            task_total: 1,
            task_captured: 1,
            order_total: 0,
            order_captured: 0,
            stored_tasks: '1',
            stored_tasks_with_normalized_subtasks: '1',
            stored_orders: '0',
            stored_orders_with_assignees: '0',
          },
        ],
      };
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );
    await expect(sync.exportForSql('764', ['tasks'])).resolves.toMatchObject({
      rows: [{ source: 'tasks', id: 2032, groupId: '764', sourceJson: source }],
      sourceCompleteness: 'complete',
    });
    expect(query).toHaveBeenCalledTimes(3);
  });

  it('restricts an exact Work Order export at the database boundary', async () => {
    const query = jest.fn(async (_sql: string, _params: unknown[]) => ({
      rows: [],
    }));
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );
    await sync.exportForSql('764', ['work_orders'], undefined, false, 1201);
    expect(query.mock.calls[0][0]).toContain('work_order_id=$3');
    expect(query.mock.calls[0][1]).toEqual(['tenant', '764', 1201]);
    await expect(sync.exportForSql('764', ['tasks'], undefined, false, 1201)).rejects.toThrow(
      'INVALID_WORK_REQUEST',
    );
  });

  it('rejects wrong-Group and altered payloads before SQL export', async () => {
    const source = JSON.stringify({
      ai_tasks: { ai_tasks_id: 2032, id_group: 999 },
      ai_subtasks: [],
    });
    const row = {
      id: '2032',
      entry_date: null,
      title: 'Leak',
      status: 'pending',
      source_read_at: new Date(),
      source_json: source,
      source_hash: createHash('sha256').update(source).digest('hex'),
    };
    const query = jest.fn(async () => ({ rows: [row] }));
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );
    await expect(sync.exportForSql('764', ['tasks'])).rejects.toThrow();
    row.source_hash = 'bad';
    await expect(sync.exportForSql('764', ['tasks'])).rejects.toThrow();
  });
  it('exports only hashed exact Work Order assignees and distinguishes uncaptured assignments', async () => {
    const source = JSON.stringify({
      item: { id_work_order: 1110, id_group: 764 },
    });
    const assignmentSource = JSON.stringify({
      status: 'success',
      status_code: 200,
      data: {
        id_work_order: 1110,
        include_deleted: false,
        assignees: [
          {
            id_feedback_assignee: 8,
            id_user: 27,
            name: 'Current user',
            state: 'active',
            reassigned: 0,
            id_group: 764,
          },
        ],
      },
    });
    const row = {
      id: '1110',
      entry_date: '2026-10-15',
      title: 'Inspection',
      status: 'pending',
      source_read_at: new Date('2026-10-16T00:00:00Z'),
      source_json: source,
      source_hash: createHash('sha256').update(source).digest('hex'),
      assignees_source_json: assignmentSource,
      assignees_source_hash: createHash('sha256').update(assignmentSource).digest('hex'),
    };
    const query = jest.fn(async (sql: string, values: unknown[] = []) => {
      void values;
      if (sql.includes('source_json,source_hash')) return { rows: [row] };
      return {
        rows: [
          {
            status: 'completed',
            task_total: 0,
            task_captured: 0,
            order_total: 1,
            order_captured: 1,
            stored_tasks: '0',
            stored_tasks_with_normalized_subtasks: '0',
            stored_orders: '1',
            stored_orders_with_assignees: '1',
          },
        ],
      };
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );
    await expect(sync.exportForSql('764', ['work_orders'], undefined, true)).resolves.toMatchObject(
      {
        rows: [
          {
            id: 1110,
            assignees: [{ assignmentId: 8, userId: 27, name: 'Current user' }],
          },
        ],
        sourceCompleteness: 'complete',
      },
    );
    const withoutPermission = await sync.exportForSql('764', ['work_orders']);
    expect(withoutPermission.rows[0].assignees).toBeNull();
    expect(query.mock.calls[2][0]).not.toContain('assignees_source_json,assignees_source_hash');
    row.assignees_source_hash = 'tampered';
    await expect(sync.exportForSql('764', ['work_orders'], undefined, true)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
  });
  it('accepts source timestamps only when the entire date and time are valid', () => {
    expect(sourceDate('2026-10-15 16:14:43')).toBe('2026-10-15');
    expect(sourceDate('2026-10-15T16:14:43.123Z')).toBe('2026-10-15');
    expect(sourceDate('2026-10-15Tinvalid')).toBeNull();
    expect(sourceDate('2026-10-15 25:00:00')).toBeNull();
    expect(sourceDate('2026-02-30 12:00:00')).toBeNull();
  });
  it('does not report complete source data when an active Work Order lacks assignee capture', async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT 'task' AS kind"))
        return {
          rows: [
            { kind: 'task', captured: '1', created: '1', undated: '0' },
            { kind: 'order', captured: '1', created: '1', undated: '0' },
          ],
        };
      expect(sql).toContain('AS stored_orders_with_assignees');
      expect(sql).toContain('assignees_source_json IS NOT NULL');
      expect(sql).toContain('assignees_source_hash IS NOT NULL');
      return {
        rows: [
          {
            status: 'completed',
            finished_at: new Date('2026-10-16T00:00:00Z'),
            task_total: 1,
            order_total: 1,
            task_captured: 1,
            order_captured: 1,
            stored_tasks_with_normalized_subtasks: '1',
            stored_orders_with_assignees: '0',
          },
        ],
      };
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );

    await expect(sync.summary('764', '2026-10-01', '2026-10-31')).resolves.toMatchObject({
      sourceCompleteness: 'not_established',
      lastCompletedAt: null,
    });
  });
  it('reports complete empty Work Order coverage directly from the source counts', async () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes("SELECT 'task' AS kind"))
        return {
          rows: [
            { kind: 'task', captured: '1', created: '1', undated: '0' },
            { kind: 'order', captured: '0', created: '0', undated: '0' },
          ],
        };
      return {
        rows: [
          {
            status: 'completed',
            finished_at: new Date('2026-10-16T00:00:00Z'),
            task_total: 1,
            order_total: 0,
            task_captured: 1,
            order_captured: 0,
            stored_tasks_with_normalized_subtasks: '1',
            stored_orders_with_assignees: '0',
          },
        ],
      };
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );

    await expect(sync.summary('764', '2026-10-01', '2026-10-31')).resolves.toMatchObject({
      sourceCompleteness: 'complete',
      lastCompletedAt: '2026-10-16T00:00:00.000Z',
    });
    expect(query).toHaveBeenCalledTimes(2);
  });
  it('captures full Group Task and Work Order records without a user context', async () => {
    const { sync, queries, orders } = fixture();
    await expect(sync.syncGroup('764')).resolves.toBe('completed');
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('INSERT INTO leaf_foundation.work_system_tasks') && values?.[2] === 2032,
      ),
    ).toBe(true);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('INSERT INTO leaf_foundation.work_system_orders') && values?.[2] === 1110,
      ),
    ).toBe(true);
    expect(orders.readAssigneesForSystem as jest.Mock).toHaveBeenCalledWith('764', 1110);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('UPDATE leaf_foundation.work_system_sync_runs SET status=') &&
          values?.[1] === 'completed',
      ),
    ).toBe(true);
    expect(queries.filter(({ sql }) => sql.includes('SET active=false')).length).toBe(2);
    expect(queries.some(({ sql }) => sql.includes('river_user_id'))).toBe(false);
  });

  it('commits normalized Task and Subtask projections in the same transaction', async () => {
    const { sync, client, queries } = fixture();
    const subtask = {
      ai_subtasks_id: 9512,
      ai_tasks_id: 2032,
      id_work_order: 1110,
      status: 'pending',
    };
    (client.getTask as jest.Mock).mockResolvedValueOnce({
      sourcePayload: {
        ai_tasks: {
          ai_tasks_id: 2032,
          id_group: 764,
          name: 'Work Permit Application',
          status: 'pending',
          id_house: 160016,
          entry_date: '2026-10-15 09:00:00',
        },
        ai_subtasks: [subtask],
        assigned_admin: null,
      },
      task: {
        ai_tasks_id: 2032,
        id_group: 764,
        name: 'Work Permit Application',
        status: 'pending',
        id_house: 160016,
        entry_date: '2026-10-15 09:00:00',
      },
      subtasks: [subtask],
      subtasksComplete: true,
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-10-15T09:00:00Z'),
    });

    await expect(sync.syncGroup('764')).resolves.toBe('completed');
    const parentInsert = queries.findIndex(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.work_system_tasks'),
    );
    const childInsert = queries.findIndex(({ sql }) =>
      sql.includes('INSERT INTO leaf_foundation.work_system_subtasks'),
    );
    const commit = queries.findIndex(({ sql }) => sql === 'COMMIT');
    expect(queries[parentInsert]?.sql).toContain('subtasks_normalized');
    expect(queries[childInsert]?.values).toEqual([
      'tenant',
      '764',
      2032,
      JSON.stringify([
        {
          ai_subtasks_id: 9512,
          id_work_order: 1110,
          status: 'pending',
          source_json: JSON.stringify(subtask),
          source_hash: createHash('sha256').update(JSON.stringify(subtask)).digest('hex'),
        },
      ]),
    ]);
    expect(queries.findIndex(({ sql }) => sql === 'BEGIN')).toBeLessThan(parentInsert);
    expect(parentInsert).toBeLessThan(childInsert);
    expect(childInsert).toBeLessThan(commit);
  });

  it('does not store a Task whose source Group differs from the requested Group', async () => {
    const { sync, queries } = fixture(765);
    await expect(sync.syncGroup('764')).resolves.toBe('partial');
    expect(
      queries.some(({ sql }) => sql.includes('INSERT INTO leaf_foundation.work_system_tasks')),
    ).toBe(false);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('work_system_sync_failures') &&
          values?.[1] === 'task' &&
          values?.[2] === 2032,
      ),
    ).toBe(true);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('UPDATE leaf_foundation.work_system_sync_runs SET status=') &&
          values?.[1] === 'partial',
      ),
    ).toBe(true);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('UPDATE leaf_foundation.work_system_tasks') &&
          sql.includes('active=false') &&
          values?.[2] === 2032,
      ),
    ).toBe(true);
    expect(queries.some(({ sql }) => sql.includes('work_system_orders SET active=false'))).toBe(
      false,
    );
  });

  it('does not claim a complete Work Order inventory when assignee capture fails', async () => {
    const { sync, orders, queries } = fixture();
    (orders.readAssigneesForSystem as jest.Mock).mockRejectedValueOnce(new Error('source down'));
    await expect(sync.syncGroup('764')).resolves.toBe('partial');
    expect(
      queries.some(({ sql }) => sql.includes('INSERT INTO leaf_foundation.work_system_orders')),
    ).toBe(false);
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('work_system_sync_failures') &&
          values?.[1] === 'work_order' &&
          values?.[2] === 1110,
      ),
    ).toBe(true);
    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(false);
  });

  it('hides a previously captured Work Order after the source reports another Group', async () => {
    const { sync, orders, queries } = fixture();
    (orders.readExactForSystem as jest.Mock).mockResolvedValueOnce({
      requestedGroupId: '764',
      requestedWorkOrderId: '1110',
      sourceGroupId: 765,
      sourceWorkOrderId: 1110,
      sourceTool: 'get_work_orders',
      sourcePayload: '{}',
      sourceReadAt: new Date(),
    });
    await expect(sync.syncGroup('764')).resolves.toBe('partial');
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('work_system_orders SET active=false') && values?.[2] === 1110,
      ),
    ).toBe(true);
    expect(orders.readAssigneesForSystem as jest.Mock).not.toHaveBeenCalled();
  });

  it('refuses unregistered Groups before source reads', async () => {
    const { sync, client } = fixture();
    await expect(sync.syncGroup('0')).rejects.toThrow('INVALID_WORK_ID');
    expect(client.listTaskIds as jest.Mock).not.toHaveBeenCalled();
  });

  it('checks the stored Task hash and Group identity before returning it', async () => {
    const source = JSON.stringify({
      ai_tasks: {
        ai_tasks_id: 2032,
        id_group: 764,
        name: 'Work Permit Application',
      },
      ai_subtasks: [],
      assigned_admin: null,
    });
    const query = jest.fn().mockResolvedValue({
      rows: [
        {
          source_json: source,
          source_hash: createHash('sha256').update(source).digest('hex'),
          source_read_at: new Date('2026-10-15T09:00:00Z'),
        },
      ],
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );
    await expect(sync.getTaskForTenant('different-tenant', '764', 2032)).rejects.toThrow(
      'WORK_SCOPE_CHANGED',
    );
    expect(query).not.toHaveBeenCalled();
    await expect(sync.getTask('764', 2032)).resolves.toMatchObject({
      groupId: '764',
      taskId: 2032,
      sourcePayload: { ai_tasks: { name: 'Work Permit Application' } },
    });
    expect(query.mock.calls[0][0]).toContain('AND active=true');
    query.mockResolvedValueOnce({
      rows: [
        {
          source_json: source,
          source_hash: 'wrong',
          source_read_at: new Date(),
        },
      ],
    });
    await expect(sync.getTask('764', 2032)).rejects.toThrow('STORED_WORK_PAYLOAD_HASH_MISMATCH');
  });

  it('searches the Group Task snapshot, validates rows inline, and returns coverage once', async () => {
    const source = JSON.stringify({
      ai_tasks: {
        ai_tasks_id: 2032,
        id_group: 764,
        name: 'Work Permit Application',
        status: 'pending',
      },
      ai_subtasks: [{ ai_subtasks_id: 9512, ai_tasks_id: 2032, id_work_order: 1110 }],
    });
    const row = {
      task_id: '2032',
      source_json: source,
      source_hash: createHash('sha256').update(source).digest('hex'),
      source_read_at: new Date('2026-10-15T09:00:00Z'),
    };
    const query = jest.fn(async (sql: string, _values?: unknown[]) => {
      if (sql.includes('COUNT(*)::text AS total')) return { rows: [{ total: '1' }] };
      if (sql.includes('SELECT task_id::text AS task_id') && sql.includes('source_json,source_hash'))
        return { rows: [row] };
      if (sql.includes('FROM leaf_foundation.work_system_subtasks'))
        return {
          rows: [
            {
              task_id: '2032',
              subtask_id: '9512',
              work_order_id: '1110',
              status: null,
              source_json: JSON.stringify({
                ai_subtasks_id: 9512,
                ai_tasks_id: 2032,
                id_work_order: 1110,
              }),
              source_hash: createHash('sha256')
                .update(JSON.stringify({
                  ai_subtasks_id: 9512,
                  ai_tasks_id: 2032,
                  id_work_order: 1110,
                }))
                .digest('hex'),
            },
          ],
        };
      if (sql.includes('FROM leaf_foundation.work_system_sync_runs'))
        return {
          rows: [
            {
              status: 'completed',
              task_total: 1,
              order_total: 0,
              task_captured: 1,
              order_captured: 0,
              stored_tasks: '1',
              stored_tasks_with_normalized_subtasks: '1',
              stored_orders: '0',
              stored_orders_with_assignees: '0',
            },
          ],
        };
      throw new Error(`UNEXPECTED_QUERY: ${sql}`);
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );

    await expect(
      sync.searchTasks('764', {
        query: 'permit',
        status: 'pending',
        assignment: 'mine',
        leafUserId: '41',
        limit: 25,
        offset: 0,
      }),
    ).resolves.toMatchObject({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'complete',
      tasks: [
        {
          groupId: '764',
          taskId: 2032,
          sourcePayload: { ai_tasks: { name: 'Work Permit Application' } },
        },
      ],
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
    });
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0]?.[0]).toContain("status ILIKE '%' || $6 || '%'");
    expect(query.mock.calls[0]?.[0]).toContain(
      "assigned_user #>> '{ai_subtasks_users,id_user}'=$8",
    );
    expect(query.mock.calls[0]?.[1]).toEqual([
      'tenant',
      '764',
      'permit',
      null,
      null,
      'pending',
      'mine',
      '41',
    ]);
    expect(query.mock.calls[1]?.[0]).toContain('LIMIT $9 OFFSET $10');
    expect(query.mock.calls[1]?.[1]).toEqual([
      'tenant',
      '764',
      'permit',
      null,
      null,
      'pending',
      'mine',
      '41',
      25,
      0,
    ]);
  });

  it('stops a running backfill before the next source page and records the interrupted run', async () => {
    const { sync, client, orders, queries } = fixture();
    const getTask = client.getTask as jest.Mock;
    getTask.mockImplementation(async () => {
      sync.stop();
      return {
        sourcePayload: { ai_tasks: {}, ai_subtasks: [] },
        task: {},
        subtasks: [],
        subtasksComplete: true,
        sourceReadAt: new Date(),
      };
    });
    await expect(sync.syncGroup('764')).resolves.toBe('failed');
    expect(orders.listIds as jest.Mock).not.toHaveBeenCalled();
    expect(
      queries.some(
        ({ sql, values }) =>
          sql.includes('UPDATE leaf_foundation.work_system_sync_runs SET status=') &&
          values?.[8] === 'SYSTEM_SYNC_STOPPED',
      ),
    ).toBe(true);
    expect(queries.some(({ sql }) => sql.includes('SET active=false'))).toBe(false);
  });

  it('requires exact Subtask identity and parent Task when finding Work Order relationships', async () => {
    const query = jest.fn(async (sql: string, _values?: unknown[]) => {
      if (sql.includes('COUNT(*)::text AS total')) return { rows: [{ total: '0' }] };
      if (sql.includes('SELECT task_id')) return { rows: [] };
      return {
        rows: [
          {
            status: 'partial',
            task_total: 1,
            task_captured: 0,
            order_total: 1,
            order_captured: 0,
            stored_tasks: '0',
            stored_orders: '0',
            stored_orders_with_assignees: '0',
          },
        ],
      };
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );
    await expect(sync.tasksForWorkOrder('764', 1110, 10, 0)).resolves.toMatchObject({
      workOrderId: 1110,
      sourceCompleteness: 'not_established',
      tasks: [],
    });
    const relationshipQueries = query.mock.calls
      .map(([sql]) => sql)
      .filter((sql) => sql.includes('FROM leaf_foundation.work_system_subtasks'));
    expect(relationshipQueries).toHaveLength(2);
    for (const sql of relationshipQueries) {
      expect(sql).toContain('subtasks_normalized=true');
      expect(sql).toContain('subtask.task_id=work_system_tasks.task_id');
    }
  });

  it('returns only a hash-verified Task whose source payload has the exact Group and Work Order IDs', async () => {
    const sourcePayload = {
      ai_tasks: { ai_tasks_id: 2061, id_group: 764, name: 'Verify repair' },
      ai_subtasks: [
        { ai_subtasks_id: 9646, ai_tasks_id: 2061, id_work_order: 1110, status: 'pending' },
      ],
    };
    const sourceJson = JSON.stringify(sourcePayload);
    const sourceHash = createHash('sha256').update(sourceJson).digest('hex');
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('COUNT(*)::text AS total')) return { rows: [{ total: '1' }] };
      if (sql.includes('SELECT task_id FROM leaf_foundation.work_system_tasks'))
        return { rows: [{ task_id: '2061' }] };
      if (sql.includes('SELECT source_json,source_hash,source_read_at'))
        return {
          rows: [{ source_json: sourceJson, source_hash: sourceHash, source_read_at: new Date() }],
        };
      if (sql.includes('FROM leaf_foundation.work_system_sync_runs'))
        return {
          rows: [
            {
              status: 'completed',
              task_total: 1,
              order_total: 1,
              task_captured: 1,
              order_captured: 1,
              stored_tasks: '1',
              stored_tasks_with_normalized_subtasks: '1',
              stored_orders: '1',
              stored_orders_with_assignees: '1',
            },
          ],
        };
      return { rows: [] };
    });
    const sync = new LeafSystemWorkSync(
      { query } as unknown as Pool,
      'tenant',
      {} as LeafWorkClient,
      {} as LeafWorkOrderMcpReader,
    );

    const result = await sync.tasksForWorkOrder('764', 1110, 25, 0);

    expect(result).toMatchObject({
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'complete',
      groupId: '764',
      workOrderId: 1110,
      page: { unit: 'tasks', total: 1, hasMore: false },
      tasks: [
        {
          groupId: '764',
          taskId: 2061,
          sourcePayload: {
            ai_tasks: { ai_tasks_id: 2061 },
            ai_subtasks: [{ ai_subtasks_id: 9646, id_work_order: 1110 }],
          },
        },
      ],
    });
    expect(query.mock.calls.some(([sql]) => sql.includes('active=true'))).toBe(true);
  });
});
