import express from 'express';
import request from 'supertest';
import type { Pool } from 'pg';
import type { LeafWorkClient } from './client';
import type { LeafWorkOrderMcpReader } from './work-order-mcp-reader';
import {
  createLeafWorkIdPushRouter,
  LeafWorkIdPushService,
  isValidLeafWorkPushToken,
} from './id-push';

function fixture({ groupAuthorized = true, groupLock = true, unlockFails = false } = {}) {
  const statements: { sql: string; values?: unknown[] }[] = [];
  const query = jest.fn(async (sql: string, values?: unknown[]) => {
    statements.push({ sql, values });
    if (sql.includes('pg_try_advisory_lock')) return { rows: [{ locked: groupLock }], rowCount: 1 };
    if (sql.includes('pg_advisory_unlock') && unlockFails) throw new Error('unlock failed');
    if (sql.includes('pg_advisory_unlock'))
      return { rows: [{ pg_advisory_unlock: true }], rowCount: 1 };
    if (sql.includes('FROM leaf_foundation.memberships'))
      return groupAuthorized
        ? { rows: [{ '?column?': 1 }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    return { rows: [], rowCount: 1 };
  });
  const pool = {
    query,
    connect: jest.fn(async () => ({ query, release })),
  } as unknown as Pool;
  const release = jest.fn();
  const task = {
    ai_tasks_id: 2032,
    id_group: 764,
    name: 'Leak inspection',
    status: 'pending',
    id_house: null,
    entry_date: '2026-10-20 09:00:00',
  };
  const tasks = {
    getTask: jest.fn().mockResolvedValue({
      task,
      subtasks: [{ ai_subtasks_id: 312, ai_tasks_id: 2032 }],
      subtasksComplete: true,
      sourcePayload: {
        ai_tasks: task,
        ai_subtasks: [{ ai_subtasks_id: 312, ai_tasks_id: 2032 }],
      },
      sourceReadAt: new Date('2026-10-20T09:00:00Z'),
    }),
  } as unknown as LeafWorkClient;
  const orders = {
    readExactForSystem: jest.fn().mockResolvedValue({
      requestedGroupId: '764',
      requestedWorkOrderId: '998',
      sourceGroupId: 764,
      sourceWorkOrderId: 998,
      sourceTool: 'get_work_orders',
      sourcePayload: JSON.stringify({
        item: {
          id_group: 764,
          id_work_order: 998,
          title: 'Repair leak',
          status: 'pending',
          content: 'Repair',
          entry_date: '2026-10-20 09:00:00',
        },
      }),
      sourceReadAt: new Date('2026-10-20T09:00:00Z'),
    }),
    readAssigneesForSystem: jest
      .fn()
      .mockResolvedValue({ assignees: [], sourcePayload: '{"assignees":[]}' }),
  } as unknown as LeafWorkOrderMcpReader;
  return {
    service: new LeafWorkIdPushService(pool, 'tenant', tasks, orders),
    statements,
    tasks,
    orders,
    release,
  };
}

describe('PMS exact work-ID push', () => {
  it('refreshes exact Task/Subtask and Work Order IDs into the shared system snapshot', async () => {
    const { service, statements, tasks, orders } = fixture();
    const result = await service.refresh({
      id_group: '764',
      new_task_list: [2032],
      new_wo_list: [998],
    });

    expect(result.status).toBe('completed');
    expect(result.items).toEqual([
      { kind: 'task', id: 2032, status: 'updated' },
      { kind: 'work_order', id: 998, status: 'updated' },
    ]);
    expect(tasks.getTask).toHaveBeenCalledWith('764', 2032);
    expect(orders.readExactForSystem).toHaveBeenCalledWith('764', 998);
    expect(
      statements.some(({ sql }) => sql.includes('INSERT INTO leaf_foundation.work_system_tasks')),
    ).toBe(true);
    expect(
      statements.some(({ sql }) => sql.includes('INSERT INTO leaf_foundation.work_system_orders')),
    ).toBe(true);
    expect(
      statements.some(({ sql }) => sql.includes('UPDATE leaf_foundation.work_system_sync_runs')),
    ).toBe(false);
  });

  it('rejects unregistered Groups before source reads', async () => {
    const { service, tasks } = fixture({ groupAuthorized: false });

    await expect(service.refresh({ id_group: '765', new_task_list: [2032] })).rejects.toMatchObject(
      {
        code: 'GROUP_NOT_AUTHORIZED',
      },
    );
    expect(tasks.getTask).not.toHaveBeenCalled();
  });

  it('does not race a running full Group sync', async () => {
    const { service, tasks, statements } = fixture({ groupLock: false });
    await expect(service.refresh({ id_group: '764', new_task_list: [2032] })).rejects.toMatchObject(
      { code: 'WORK_SYNC_IN_PROGRESS' },
    );
    expect(tasks.getTask).not.toHaveBeenCalled();
    expect(
      statements.some(({ sql }) => sql.includes('INSERT INTO leaf_foundation.work_id_push_runs')),
    ).toBe(false);
  });

  it('releases the acquired connection exactly once when advisory unlock fails', async () => {
    const { service, release } = fixture({ unlockFails: true });

    await expect(service.refresh({ id_group: '764', new_task_list: [2032] })).rejects.toMatchObject(
      { code: 'WORK_SYNC_LOCK_RELEASE_FAILED' },
    );

    expect(release).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledWith(
      expect.objectContaining({ message: 'WORK_SYNC_LOCK_RELEASE_FAILED' }),
    );
  });

  it('accepts the numeric Group ID used by the official PMS MCP contract', async () => {
    const { service, tasks } = fixture();

    await expect(service.refresh({ id_group: 764, new_task_list: [2032] })).resolves.toMatchObject({
      id_group: '764',
      status: 'completed',
    });
    expect(tasks.getTask).toHaveBeenCalledWith('764', 2032);
  });

  it('does not claim success or overwrite when a source record belongs to another Group', async () => {
    const { service, statements, tasks } = fixture();
    (tasks.getTask as jest.Mock).mockResolvedValueOnce({
      task: {
        ai_tasks_id: 2032,
        id_group: 765,
        name: 'Wrong group',
        status: 'pending',
      },
      subtasks: [],
      subtasksComplete: true,
      sourcePayload: {},
      sourceReadAt: new Date(),
    });

    const result = await service.refresh({
      id_group: '764',
      new_task_list: [2032],
    });

    expect(result.status).toBe('failed');
    expect(result.items[0]).toMatchObject({
      kind: 'task',
      id: 2032,
      status: 'failed',
    });
    expect(
      statements.some(({ sql }) => sql.includes('INSERT INTO leaf_foundation.work_system_tasks')),
    ).toBe(false);
  });

  it('deduplicates IDs and rejects malformed, empty, or oversized requests', async () => {
    const { service, tasks } = fixture();
    const result = await service.refresh({
      id_group: '764',
      new_task_list: [2032, 2032],
    });
    expect(result.items).toHaveLength(1);
    expect(tasks.getTask).toHaveBeenCalledTimes(1);
    await expect(service.refresh({ id_group: '764' })).rejects.toMatchObject({
      code: 'INVALID_WORK_PUSH_REQUEST',
    });
    await expect(
      service.refresh({ id_group: '764', new_task_list: ['2032'] }),
    ).resolves.toMatchObject({ status: 'completed' });
    await expect(
      service.refresh({ id_group: '764', new_task_list: ['02032'] }),
    ).rejects.toMatchObject({ code: 'INVALID_WORK_PUSH_REQUEST' });
    await expect(
      service.refresh({
        id_group: '764',
        new_task_list: Array.from({ length: 201 }, (_, i) => i + 1),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_WORK_PUSH_REQUEST' });
  });

  it('compares configured service tokens without accepting missing or unequal values', () => {
    expect(isValidLeafWorkPushToken('credential', 'credential')).toBe(true);
    expect(isValidLeafWorkPushToken(undefined, 'credential')).toBe(false);
    expect(isValidLeafWorkPushToken('wrong', 'credential')).toBe(false);
    expect(isValidLeafWorkPushToken('x'.repeat(513), 'x'.repeat(513))).toBe(false);
  });

  it('protects the HTTP endpoint with the configured service credential', async () => {
    const refresh = jest.fn().mockResolvedValue({
      runId: 'run-1',
      id_group: '764',
      status: 'completed',
      items: [{ kind: 'task', id: 2032, status: 'updated' }],
    });
    const app = express();
    app.use(express.json());
    app.use(
      '/api/integrations/pms/work-ids',
      createLeafWorkIdPushRouter({
        service: { refresh } as unknown as LeafWorkIdPushService,
        getToken: () => 'pms-secret',
        ready: Promise.resolve(),
      }),
    );

    const denied = await request(app)
      .post('/api/integrations/pms/work-ids')
      .send({ id_group: '764', new_task_list: [2032] });
    expect(denied.status).toBe(401);
    expect(refresh).not.toHaveBeenCalled();

    const accepted = await request(app)
      .post('/api/integrations/pms/work-ids')
      .set('Authorization', 'Bearer pms-secret')
      .send({ id_group: '764', new_task_list: [2032] });
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      success: true,
      status: 'completed',
      id_group: '764',
    });
    expect(accepted.headers['cache-control']).toBe('no-store');
    expect(refresh).toHaveBeenCalledWith({
      id_group: '764',
      new_task_list: [2032],
    });
  });

  it('fails closed when no service token is configured', async () => {
    const refresh = jest.fn();
    const app = express();
    app.use(express.json());
    app.use(
      createLeafWorkIdPushRouter({
        service: { refresh } as unknown as LeafWorkIdPushService,
        getToken: () => undefined,
        ready: Promise.resolve(),
      }),
    );

    const response = await request(app)
      .post('/')
      .set('Authorization', 'Bearer any-token')
      .send({ id_group: '764', new_task_list: [2032] });

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      success: false,
      code: 'INTEGRATION_UNAUTHORIZED',
    });
    expect(refresh).not.toHaveBeenCalled();
  });
});
