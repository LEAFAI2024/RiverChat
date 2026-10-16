import { LeafWorkClient } from './client';
import { maxWorkResponseBytes } from './limits';

const endpoint = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools';
const task = { ai_tasks_id: 2061, id_group: 764, name: 'Inspect', status: 'pending' };
const subtask = (id: number) => ({ ai_subtasks_id: id, ai_tasks_id: 2061, id_work_order: 1142 });

function clientFor(handler: (name: string, args: Record<string, unknown>) => object | string) {
  const fetchImpl = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body));
    const value = handler(request.params.name, request.params.arguments);
    return new Response(
      JSON.stringify({
        jsonrpc: '2.0',
        id: request.id,
        result: {
          content: [
            { type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) },
          ],
        },
      }),
      { status: 200 },
    );
  });
  return { client: new LeafWorkClient(endpoint, fetchImpl), fetchImpl };
}

describe('LeafWorkClient official Group-scoped source contract', () => {
  test('discovers only Group-owned Task IDs and exposes the source total/cursor', async () => {
    const { client, fetchImpl } = clientFor(() => ({
      items: [{ ...task, ai_tasks_id: '2061' }],
      total: 2,
      has_more: true,
      next_cursor: 'next',
      snapshot_at: 'snapshot-1',
    }));
    await expect(client.listTaskIds('764', null)).resolves.toEqual({
      ids: [2061],
      total: 2,
      hasMore: true,
      nextCursor: 'next',
      snapshotAt: 'snapshot-1',
    });
    expect(JSON.parse(String(fetchImpl.mock.calls[0][1]?.body)).params).toEqual({
      name: 'get_ai_tasks',
      arguments: { id_group: 764, limit: 200, include_total: true },
    });
  });

  test('rejects a cross-Group Task and repeated ID in a source page', async () => {
    await expect(
      clientFor(() => ({
        items: [{ ...task, id_group: 765 }],
        total: 1,
        has_more: false,
        next_cursor: null,
        snapshot_at: 's',
      })).client.listTaskIds('764', null),
    ).rejects.toThrow('INVALID_WORK_RESPONSE');
    await expect(
      clientFor(() => ({
        items: [task, task],
        total: 2,
        has_more: false,
        next_cursor: null,
        snapshot_at: 's',
      })).client.listTaskIds('764', null),
    ).rejects.toThrow('INVALID_WORK_RESPONSE');
  });

  test('reads every Subtask page and records complete only after source total matches', async () => {
    const { client, fetchImpl } = clientFor((_name, args) => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: args.subtask_cursor
        ? { items: [subtask(2)], total: 2, has_more: false, next_cursor: null }
        : { items: [subtask(1)], total: 2, has_more: true, next_cursor: 'next' },
    }));
    await expect(client.getTask('764', 2061)).resolves.toMatchObject({
      task,
      subtasks: [subtask(1), subtask(2)],
      subtasksComplete: true,
      sourcePayload: { ai_tasks: task, ai_subtasks: [subtask(1), subtask(2)] },
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body)).params.arguments).toMatchObject({
      id_group: 764,
      ai_tasks_id: '2061',
      subtask_cursor: 'next',
      subtask_limit: 200,
    });
  });

  test.each([
    [
      'missing assignee',
      { ai_tasks: task, subtasks: { items: [], total: 0, has_more: false, next_cursor: null } },
    ],
    [
      'wrong Group',
      {
        ai_tasks: { ...task, id_group: 765 },
        assigned_admin: null,
        subtasks: { items: [], total: 0, has_more: false, next_cursor: null },
      },
    ],
    [
      'wrong total',
      {
        ai_tasks: task,
        assigned_admin: null,
        subtasks: { items: [], total: 1, has_more: false, next_cursor: null },
      },
    ],
    [
      'wrong Subtask parent',
      {
        ai_tasks: task,
        assigned_admin: null,
        subtasks: {
          items: [{ ...subtask(1), ai_tasks_id: 2062 }],
          total: 1,
          has_more: false,
          next_cursor: null,
        },
      },
    ],
  ])('fails closed on %s', async (_label, payload) => {
    await expect(clientFor(() => payload).client.getTask('764', 2061)).rejects.toThrow(
      'INVALID_WORK_RESPONSE',
    );
  });

  test('rejects repeated subtask cursor rather than looping indefinitely', async () => {
    const { client, fetchImpl } = clientFor(() => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: { items: [], total: 1, has_more: true, next_cursor: 'same' },
    }));
    await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test.each([
    '{"ai_tasks":{"ai_tasks_id":2061,"id_group":764,"amount":9007199254740993}}',
    '{"ai_tasks":{"ai_tasks_id":2061,"id_group":764,"amount":0.10000000000000001}}',
  ])('rejects lossy source numbers before JSON parsing', async (sourceText) => {
    await expect(clientFor(() => sourceText).client.getTask('764', 2061)).rejects.toThrow(
      'INVALID_WORK_RESPONSE',
    );
  });

  test('cancels an oversized MCP envelope without accepting a partial result', async () => {
    const cancel = jest.fn();
    const body = new ReadableStream<Uint8Array>({ cancel });
    const fetchImpl = jest.fn().mockResolvedValue(
      new Response(body, {
        headers: { 'Content-Length': String(maxWorkResponseBytes + 1) },
      }),
    );
    await expect(new LeafWorkClient(endpoint, fetchImpl).getTask('764', 2061)).rejects.toThrow(
      'INVALID_WORK_ENVELOPE',
    );
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  test('rejects an unexpected MCP endpoint', () => {
    expect(() => new LeafWorkClient('https://example.com/other')).toThrow('INVALID_WORK_ENDPOINT');
  });
});
