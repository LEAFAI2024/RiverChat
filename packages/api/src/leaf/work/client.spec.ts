import { FoundationError } from '../foundation/types';
import { LeafWorkClient } from './client';

const endpoint = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools';

interface ToolRequest {
  id: string;
  params: { name: string; arguments: Record<string, unknown> };
}

function clientFor(respond: (request: ToolRequest) => unknown | Promise<unknown>): {
  client: LeafWorkClient;
  fetchImpl: jest.Mock;
} {
  const fetchImpl = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as ToolRequest;
    const data = await respond(request);
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: { content: [{ type: 'text', text: JSON.stringify(data) }] },
      }),
      { headers: { 'Content-Type': 'application/json' } },
    );
  });
  return { client: new LeafWorkClient(endpoint, fetchImpl), fetchImpl };
}

function task(id = 2067, groupId = 772) {
  return {
    ai_tasks_id: id,
    id_group: groupId,
    name: 'Water leakage assessment',
    status: 'pending',
  };
}

describe('LeafWorkClient Group-scoped Task source contract', () => {
  it('requests a Group-scoped, paged task inventory and validates the returned scope', async () => {
    const { client, fetchImpl } = clientFor((request) => {
      expect(request.params.name).toBe('get_ai_tasks');
      expect(request.params.arguments).toEqual({
        id_group: 772,
        status: 'all',
        limit: 200,
        include_total: true,
      });
      return {
        items: [{ ai_tasks_id: 2067, id_group: 772 }],
        next_cursor: 'next-page',
        has_more: true,
        snapshot_at: 'snapshot-1',
        total: 2,
      };
    });

    await expect(client.listTaskIds('772', null)).resolves.toEqual({
      ids: [2067],
      nextCursor: 'next-page',
      hasMore: true,
      total: 2,
      snapshotAt: 'snapshot-1',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('normalizes the source API numeric-string Task IDs without weakening ID validation', async () => {
    const { client } = clientFor(() => ({
      items: [{ ai_tasks_id: '2067', id_group: 772 }],
      next_cursor: null,
      has_more: false,
      snapshot_at: 'snapshot-1',
      total: 1,
    }));

    await expect(client.listTaskIds('772', null)).resolves.toMatchObject({ ids: [2067] });

    for (const ai_tasks_id of ['0', '02067', '9007199254740992']) {
      const invalidClient = clientFor(() => ({
        items: [{ ai_tasks_id, id_group: 772 }],
        next_cursor: null,
        has_more: false,
        snapshot_at: 'snapshot-1',
        total: 1,
      })).client;
      await expect(invalidClient.listTaskIds('772', null)).rejects.toMatchObject({
        code: 'INVALID_WORK_RESPONSE',
      });
    }
  });

  it('retrieves every Subtask page and preserves the full Task and Subtask source objects', async () => {
    const sourceTask = task();
    const assignedAdmin = { id_user: 27, legalname: 'Maintenance' };
    const firstSubtask = { ai_subtasks_id: 9360, ai_tasks_id: 2067, action: 'Inspect' };
    const secondSubtask = { ai_subtasks_id: 9361, ai_tasks_id: 2067, action: 'Report' };
    const { client, fetchImpl } = clientFor((request) => {
      expect(request.params.name).toBe('get_ai_task_details');
      const args = request.params.arguments;
      expect(args.id_group).toBe(772);
      expect(args.ai_tasks_id).toBe('2067');
      expect(args.include_subtasks).toBe(true);
      expect(args.subtask_limit).toBe(200);
      return {
        ai_tasks: sourceTask,
        assigned_admin: assignedAdmin,
        subtasks: {
          items: args.subtask_cursor ? [secondSubtask] : [firstSubtask],
          next_cursor: args.subtask_cursor ? null : 'subtask-page-2',
          has_more: !args.subtask_cursor,
          total: 2,
        },
      };
    });

    const result = await client.getTask('772', 2067);

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({
      task: sourceTask,
      subtasks: [firstSubtask, secondSubtask],
      subtasksComplete: true,
      sourceTool: 'get_ai_task_details',
      sourcePayload: {
        ai_tasks: sourceTask,
        ai_subtasks: [firstSubtask, secondSubtask],
        assigned_admin: assignedAdmin,
        subtask_pages: [
          { page: 1, count: 1, total: 2 },
          { page: 2, count: 1, total: 2 },
        ],
      },
    });
    expect(result.sourceReadAt).toBeInstanceOf(Date);
  });

  it('rejects a Task inventory row returned for another Group', async () => {
    const { client } = clientFor(() => ({
      items: [{ ai_tasks_id: 2067, id_group: 773 }],
      next_cursor: null,
      has_more: false,
      snapshot_at: 'snapshot-1',
      total: 1,
    }));

    await expect(client.listTaskIds('772', null)).rejects.toMatchObject({
      code: 'INVALID_WORK_RESPONSE',
    });
  });

  it('rejects a Task detail from another Group without returning it as a successful capture', async () => {
    const { client } = clientFor(() => ({
      ai_tasks: task(2067, 773),
      assigned_admin: null,
      subtasks: { items: [], next_cursor: null, has_more: false, total: 0 },
    }));

    await expect(client.getTask('772', 2067)).rejects.toMatchObject({
      code: 'WORK_SOURCE_MISMATCH',
    });
  });

  it('fails on an incomplete or inconsistent paged Subtask inventory', async () => {
    const { client } = clientFor((request) => ({
      ai_tasks: task(),
      assigned_admin: null,
      subtasks: {
        items: [],
        next_cursor: null,
        has_more: false,
        total: request.params.arguments.subtask_cursor ? 1 : 2,
      },
    }));

    await expect(client.getTask('772', 2067)).rejects.toMatchObject({
      code: 'SOURCE_TOTAL_CHANGED',
    });
  });

  it.each([
    ['invalid Group ID', () => clientFor(() => ({})).client.listTaskIds('0', null)],
    ['empty cursor', () => clientFor(() => ({})).client.listTaskIds('772', '')],
    [
      'unsafe Task ID',
      () => clientFor(() => ({})).client.getTask('772', Number.MAX_SAFE_INTEGER + 1),
    ],
  ])('validates %s before making an MCP request', async (_label, operation) => {
    await expect(operation()).rejects.toMatchObject({ code: 'INVALID_WORK_ID' });
  });

  it('rejects unsafe endpoint transport and endpoint shapes', () => {
    expect(() => new LeafWorkClient('http://18.140.20.20:80/pms/mcp/ai-tools')).toThrow(
      new FoundationError('INVALID_WORK_ENDPOINT'),
    );
    expect(() => new LeafWorkClient(`${endpoint}?token=hidden`)).toThrow(
      new FoundationError('INVALID_WORK_ENDPOINT'),
    );
  });
});
