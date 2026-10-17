import { performance } from 'node:perf_hooks';
import { LeafWorkClient } from './client';
import {
  maxWorkCapturePayloadBytes,
  maxWorkPayloadProperties,
  maxWorkResponseBytes,
  maxWorkTaskDetailDurationMs,
  maxWorkTaskDetailPages,
} from './limits';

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

  test('rejects a Subtask subtotal that cannot fit the property limit before fetching another page', async () => {
    const minimumPropertiesPerSubtask = 3;
    const basePropertyCount = 3 + Object.keys(task).length;
    const impossibleTotal =
      Math.floor((maxWorkPayloadProperties - basePropertyCount) / minimumPropertiesPerSubtask) + 1;
    const { client, fetchImpl } = clientFor(() => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: {
        items: [subtask(1)],
        total: impossibleTotal,
        has_more: true,
        next_cursor: 'next',
      },
    }));

    await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('rejects accumulated Subtask properties before fetching another page', async () => {
    const extraFields = Object.fromEntries(
      Array.from({ length: 25 }, (_, index) => [`field_${index}`, index]),
    );
    const expandedSubtask = (id: number) => ({ ...subtask(id), ...extraFields });
    const { client, fetchImpl } = clientFor((_name, args) => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: args.subtask_cursor
        ? {
            items: Array.from({ length: 200 }, (_, index) => expandedSubtask(201 + index)),
            total: 400,
            has_more: true,
            next_cursor: 'third-page',
          }
        : {
            items: Array.from({ length: 200 }, (_, index) => expandedSubtask(1 + index)),
            total: 400,
            has_more: true,
            next_cursor: 'second-page',
          },
    }));

    await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test('rejects accumulated Subtask bytes before fetching another page', async () => {
    const { client, fetchImpl } = clientFor((_name, args) => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: args.subtask_cursor
        ? {
            items: [{ ...subtask(2), details: 'x'.repeat(4096) }],
            total: 3,
            has_more: true,
            next_cursor: 'third-page',
          }
        : {
            items: [{ ...subtask(1), details: 'x'.repeat(maxWorkCapturePayloadBytes - 2048) }],
            total: 3,
            has_more: true,
            next_cursor: 'second-page',
          },
    }));

    await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['exactly the byte limit', 0, true],
    ['one byte over the byte limit', 1, false],
  ])('enforces the accumulated capture byte limit: %s', async (_label, excessBytes, accepted) => {
    const total = 400;
    const emptyCapture = { ai_tasks: task, ai_subtasks: [], assigned_admin: null };
    const emptyItems = Array.from({ length: total }, (_, index) => ({
      ...subtask(index + 1),
      details: '',
    }));
    const fixedBytes =
      Buffer.byteLength(JSON.stringify(emptyCapture), 'utf8') +
      emptyItems.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item), 'utf8'), 0) +
      total -
      1;
    const paddingBytes = maxWorkCapturePayloadBytes + excessBytes - fixedBytes;
    const evenPadding = Math.floor(paddingBytes / total);
    const remainingPadding = paddingBytes % total;
    const items = emptyItems.map((item, index) => ({
      ...item,
      details: 'x'.repeat(evenPadding + (index < remainingPadding ? 1 : 0)),
    }));
    const capture = { ai_tasks: task, ai_subtasks: items, assigned_admin: null };
    expect(Buffer.byteLength(JSON.stringify(capture), 'utf8')).toBe(
      maxWorkCapturePayloadBytes + excessBytes,
    );

    const { client, fetchImpl } = clientFor((_name, args) => {
      const secondPage = Boolean(args.subtask_cursor);
      return {
        ai_tasks: task,
        assigned_admin: null,
        subtasks: {
          items: items.slice(secondPage ? 200 : 0, secondPage ? 400 : 200),
          total,
          has_more: !secondPage,
          next_cursor: secondPage ? null : 'second-page',
        },
      };
    });

    if (accepted)
      await expect(client.getTask('764', 2061)).resolves.toMatchObject({
        subtasksComplete: true,
      });
    else await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['exactly the property limit', 1, true],
    ['one property over the limit', 2, false],
  ])(
    'enforces the accumulated capture property limit: %s',
    async (_label, extraProperties, accepted) => {
      const basePropertyCount = 3 + Object.keys(task).length;
      const minimumPerSubtask = 1 + Object.keys(subtask(1)).length;
      const total = Math.floor((maxWorkPayloadProperties - basePropertyCount) / minimumPerSubtask);
      expect(basePropertyCount + total * minimumPerSubtask + extraProperties).toBe(
        maxWorkPayloadProperties + extraProperties - 1,
      );
      const totalPages = Math.ceil(total / 200);
      const { client, fetchImpl } = clientFor((_name, args) => {
        const page = args.subtask_cursor ? Number(args.subtask_cursor) + 1 : 1;
        const start = (page - 1) * 200;
        const end = Math.min(start + 200, total);
        const items = Array.from({ length: end - start }, (_, index) => {
          const id = start + index + 1;
          return {
            ...subtask(id),
            ...(id <= extraProperties ? { additionalField: true } : {}),
          };
        });
        return {
          ai_tasks: task,
          assigned_admin: null,
          subtasks: {
            items,
            total,
            has_more: page < totalPages,
            next_cursor: page < totalPages ? String(page) : null,
          },
        };
      });

      if (accepted)
        await expect(client.getTask('764', 2061)).resolves.toMatchObject({
          subtasksComplete: true,
        });
      else await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
      expect(fetchImpl).toHaveBeenCalledTimes(totalPages);
    },
  );

  test('rejects a detail response that exceeds the page limit', async () => {
    const total = maxWorkTaskDetailPages + 1;
    const { client, fetchImpl } = clientFor((_name, args) => {
      const page = args.subtask_cursor ? Number(args.subtask_cursor) + 1 : 1;
      return {
        ai_tasks: task,
        assigned_admin: null,
        subtasks: {
          items: [subtask(page)],
          total,
          has_more: page < total,
          next_cursor: page < total ? String(page) : null,
        },
      };
    });

    await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(maxWorkTaskDetailPages);
  });

  test('stops fetching detail pages when the total deadline expires before the next page', async () => {
    const { client, fetchImpl } = clientFor(() => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: {
        items: [subtask(1)],
        total: 2,
        has_more: true,
        next_cursor: 'next',
      },
    }));
    const now = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000 + maxWorkTaskDetailDurationMs + 1);

    try {
      await expect(client.getTask('764', 2061)).rejects.toThrow('WORK_SOURCE_TRANSPORT_FAILED');
    } finally {
      now.mockRestore();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('uses the remaining total deadline as the timeout for each detail request', async () => {
    const { client, fetchImpl } = clientFor((_name, args) => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: args.subtask_cursor
        ? { items: [subtask(2)], total: 2, has_more: false, next_cursor: null }
        : { items: [subtask(1)], total: 2, has_more: true, next_cursor: 'next' },
    }));
    const now = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(12_000)
      .mockReturnValueOnce(12_000)
      .mockReturnValueOnce(12_000);
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockImplementation(() => new AbortController().signal);

    try {
      await expect(client.getTask('764', 2061)).resolves.toMatchObject({ subtasksComplete: true });
      expect(timeout).toHaveBeenNthCalledWith(1, 5000);
      expect(timeout).toHaveBeenNthCalledWith(2, 4000);
    } finally {
      now.mockRestore();
      timeout.mockRestore();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  test('fails the detail read when its in-flight request reaches the timeout signal', async () => {
    const controller = new AbortController();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchImpl = jest.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          if (!signal) {
            reject(new Error('Request signal missing'));
            return;
          }
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
          queueMicrotask(() => controller.abort(new DOMException('Timed out', 'TimeoutError')));
        }),
    );

    try {
      await expect(new LeafWorkClient(endpoint, fetchImpl).getTask('764', 2061)).rejects.toThrow(
        'WORK_SOURCE_TRANSPORT_FAILED',
      );
      expect(timeout).toHaveBeenCalledWith(5000);
    } finally {
      timeout.mockRestore();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('reports a response-body timeout as a transport failure', async () => {
    const controller = new AbortController();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    const fetchImpl = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const signal = init?.signal;
      if (!signal) throw new Error('Request signal missing');
      const body = new ReadableStream<Uint8Array>({
        start(stream) {
          signal.addEventListener('abort', () => stream.error(signal.reason), { once: true });
          queueMicrotask(() => controller.abort(new DOMException('Timed out', 'TimeoutError')));
        },
      });
      return new Response(body, { status: 200 });
    });

    try {
      await expect(new LeafWorkClient(endpoint, fetchImpl).getTask('764', 2061)).rejects.toThrow(
        'WORK_SOURCE_TRANSPORT_FAILED',
      );
      expect(timeout).toHaveBeenCalledWith(5000);
    } finally {
      timeout.mockRestore();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('rejects a final detail page that completes after the total deadline', async () => {
    const { client, fetchImpl } = clientFor(() => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: {
        items: [subtask(1)],
        total: 1,
        has_more: false,
        next_cursor: null,
      },
    }));
    const now = jest
      .spyOn(performance, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(1000 + maxWorkTaskDetailDurationMs + 1);

    try {
      await expect(client.getTask('764', 2061)).rejects.toThrow('WORK_SOURCE_TRANSPORT_FAILED');
    } finally {
      now.mockRestore();
    }
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  test('accepts completion on the final allowed detail page', async () => {
    const { client, fetchImpl } = clientFor((_name, args) => {
      const page = args.subtask_cursor ? Number(args.subtask_cursor) + 1 : 1;
      return {
        ai_tasks: task,
        assigned_admin: null,
        subtasks: {
          items: [subtask(page)],
          total: maxWorkTaskDetailPages,
          has_more: page < maxWorkTaskDetailPages,
          next_cursor: page < maxWorkTaskDetailPages ? String(page) : null,
        },
      };
    });

    await expect(client.getTask('764', 2061)).resolves.toMatchObject({
      subtasksComplete: true,
      subtasks: Array.from({ length: maxWorkTaskDetailPages }, (_, index) => subtask(index + 1)),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(maxWorkTaskDetailPages);
  });

  test('rejects an empty Subtask page even when the source advances its cursor', async () => {
    const { client, fetchImpl } = clientFor((_name, args) => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks:
        args.subtask_cursor === 'first-page'
          ? { items: [], total: 2, has_more: true, next_cursor: 'second-page' }
          : { items: [subtask(1)], total: 2, has_more: true, next_cursor: 'first-page' },
    }));

    await expect(client.getTask('764', 2061)).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchImpl.mock.calls[1][1]?.body)).params.arguments).toMatchObject({
      subtask_cursor: 'first-page',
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
    const { client, fetchImpl } = clientFor((_name, args) => ({
      ai_tasks: task,
      assigned_admin: null,
      subtasks: {
        items: [subtask(args.subtask_cursor ? 2 : 1)],
        total: 2,
        has_more: true,
        next_cursor: 'same',
      },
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
