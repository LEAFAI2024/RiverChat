import type { AuthContext } from '../foundation/types';
import { LeafWorkOrderMcpReader } from './work-order-mcp-reader';

const endpoint = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools';
const context = {} as AuthContext;
const order = {
  id_work_order: 1016,
  id_group: 764,
  title: 'Fixture inspection',
  status: 'pending',
  priority: 'normal',
  created_by_name: 'System',
};
const fullOrder = {
  ...order,
  content: 'Synthetic inspection details',
  entry_date: '2026-10-01 10:00:00',
  date: null,
  due_date: null,
};
const duplicateTopLevelItemText = `{"item":${JSON.stringify(fullOrder)},"item":${JSON.stringify(fullOrder)}}`;
const duplicateGroupIdText = JSON.stringify({ item: fullOrder }).replace(
  '"id_group":764',
  '"id_group":763,"id_group":764',
);

function pageText(
  items: object[],
  total = items.length,
  next_cursor: string | null = null,
): string {
  return JSON.stringify({
    items,
    next_cursor,
    has_more: next_cursor !== null,
    snapshot_at: '2026-10-16T00:00:00Z',
    total,
  });
}

function responseFor(text: string, mutate?: (request: Record<string, unknown>) => unknown) {
  const fetchMock = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(
      JSON.stringify(
        mutate?.(request) ?? {
          jsonrpc: '2.0',
          id: request.id,
          result: { isError: false, content: [{ type: 'text', text }] },
        },
      ),
      { headers: { 'content-type': 'application/json' } },
    );
  });
  return fetchMock;
}

describe('LeafWorkOrderMcpReader', () => {
  test('reads one exact Group-scoped full Work Order detail and preserves its source payload', async () => {
    const text = JSON.stringify({ item: fullOrder });
    const fetchMock = responseFor(text);
    const reader = new LeafWorkOrderMcpReader(endpoint, fetchMock);
    const result = await reader.readExact(context, '764', 1016);

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params).toEqual({
      name: 'get_work_orders',
      arguments: {
        id_group: 764,
        work_order_id: 1016,
        limit: 1,
        include_total: false,
        detail_level: 'full',
      },
    });
    expect(result).toEqual({
      requestedGroupId: '764',
      requestedWorkOrderId: '1016',
      sourceGroupId: 764,
      sourceWorkOrderId: 1016,
      sourceIdentity: 'pms:764:1016',
      sourceTool: 'get_work_orders',
      sourcePayload: text,
      sourceReadAt: expect.any(Date),
    });
  });

  test.each([
    ['no item', JSON.stringify({})],
    ['empty item', JSON.stringify({ item: {} })],
    ['duplicate top-level item keys', duplicateTopLevelItemText],
    ['duplicate Group identity keys', duplicateGroupIdText],
    [
      'multiple matching entries',
      JSON.stringify({ item: fullOrder, items: [fullOrder, fullOrder] }),
    ],
    ['ambiguous item and page envelope', JSON.stringify({ item: fullOrder, items: [fullOrder] })],
    ['missing required content', JSON.stringify({ item: { ...fullOrder, content: undefined } })],
    [
      'missing required entry date',
      JSON.stringify({ item: { ...fullOrder, entry_date: undefined } }),
    ],
    [
      'missing required creator',
      JSON.stringify({ item: { ...fullOrder, created_by_name: undefined } }),
    ],
    [
      'unsafe category identifier',
      JSON.stringify({ item: { ...fullOrder, id_category: '9007199254740992' } }),
    ],
  ])('fails closed for %s', async (_label, text) => {
    const reader = new LeafWorkOrderMcpReader(endpoint, responseFor(text as string));
    await expect(reader.readExact(context, '764', 1016)).rejects.toThrow('INVALID_WORK_RESPONSE');
  });

  test.each([
    ['different Group', { ...fullOrder, id_group: 765 }],
    ['different Work Order', { ...fullOrder, id_work_order: 1017 }],
  ])('rejects a source identity mismatch for %s', async (_label, item) => {
    const reader = new LeafWorkOrderMcpReader(endpoint, responseFor(JSON.stringify({ item })));
    await expect(reader.readExact(context, '764', 1016)).rejects.toThrow('WORK_SOURCE_MISMATCH');
  });

  test.each([
    [
      'MCP semantic error',
      {
        jsonrpc: '2.0',
        result: { isError: true, content: [{ type: 'text', text: 'source error' }] },
      },
    ],
    ['JSON-RPC error', { jsonrpc: '2.0', error: { code: -32000, message: 'source error' } }],
  ])('does not accept %s as a detail response', async (_label, payload) => {
    const fetchMock = responseFor('{}', (request) => ({ ...payload, id: request.id }));
    const reader = new LeafWorkOrderMcpReader(endpoint, fetchMock);
    await expect(reader.readExact(context, '764', 1016)).rejects.toThrow('INVALID_WORK_ENVELOPE');
  });

  test('classifies a response body stream interruption as a transport failure', async () => {
    const fetchMock = jest.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0"'));
              controller.error(new Error('synthetic stream interruption'));
            },
          }),
          { headers: { 'content-type': 'application/json' } },
        ),
    );
    const reader = new LeafWorkOrderMcpReader(endpoint, fetchMock);

    await expect(reader.readExact(context, '764', 1016)).rejects.toThrow(
      'WORK_SOURCE_TRANSPORT_FAILED',
    );
  });

  test('reads a Group-scoped Work Order page with every source result field verified', async () => {
    const text = pageText([order], 2, 'opaque-page-cursor');
    const fetchMock = responseFor(text);
    const result = await new LeafWorkOrderMcpReader(endpoint, fetchMock).listIds('764', null);

    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params).toEqual({
      name: 'get_work_orders',
      arguments: { id_group: 764, status: 'all', priority: 'all', limit: 5000 },
    });
    expect(result).toEqual({
      ids: [1016],
      nextCursor: 'opaque-page-cursor',
      hasMore: true,
      total: 2,
      snapshotAt: '2026-10-16T00:00:00Z',
    });
  });

  test('forwards the exact source cursor through complete pagination', async () => {
    const requests: Record<string, unknown>[] = [];
    const texts = [
      pageText([order], 2, 'opaque-page-cursor'),
      pageText([{ ...order, id_work_order: 1017 }], 2),
    ];
    const fetchMock = jest.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>;
      requests.push(request);
      const index = requests.length - 1;
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { isError: false, content: [{ type: 'text', text: texts[index] }] },
        }),
        { headers: { 'content-type': 'application/json' } },
      );
    });
    const reader = new LeafWorkOrderMcpReader(endpoint, fetchMock);
    const first = await reader.listIds('764', null);
    const second = await reader.listIds('764', first.nextCursor);

    expect(second).toEqual({
      ids: [1017],
      nextCursor: null,
      hasMore: false,
      total: 2,
      snapshotAt: '2026-10-16T00:00:00Z',
    });
    expect((requests[1].params as { arguments: object }).arguments).toEqual({
      id_group: 764,
      status: 'all',
      priority: 'all',
      limit: 5000,
      cursor: 'opaque-page-cursor',
    });
  });

  test.each([
    ['missing pagination metadata', JSON.stringify({ items: [order] }), 'INVALID_WORK_RESPONSE'],
    ['item from another Group', pageText([{ ...order, id_group: 765 }]), 'WORK_SOURCE_MISMATCH'],
    ['duplicate Work Order IDs', pageText([order, order]), 'INVALID_WORK_RESPONSE'],
    [
      'item missing a required source field',
      pageText([{ ...order, created_by_name: '' }]),
      'INVALID_WORK_RESPONSE',
    ],
    [
      'more pages without a cursor',
      JSON.stringify({ ...JSON.parse(pageText([order])), has_more: true }),
      'INVALID_WORK_RESPONSE',
    ],
    [
      'next cursor on a final page',
      JSON.stringify({ ...JSON.parse(pageText([order])), next_cursor: 'unexpected-cursor' }),
      'INVALID_WORK_RESPONSE',
    ],
    ['empty nonzero source page', pageText([], 1), 'INVALID_WORK_RESPONSE'],
    ['page count exceeds source total', pageText([order], 0), 'INVALID_WORK_RESPONSE'],
  ])('rejects %s', async (_name, text, code) => {
    const reader = new LeafWorkOrderMcpReader(endpoint, responseFor(text as string));
    await expect(reader.listIds('764', null)).rejects.toThrow(code as string);
  });

  test('rejects a cursor loop and an invalid cursor before returning a page', async () => {
    const loopingReader = new LeafWorkOrderMcpReader(
      endpoint,
      responseFor(pageText([order], 2, 'same-cursor')),
    );
    await expect(loopingReader.listIds('764', 'same-cursor')).rejects.toThrow(
      'INVALID_WORK_RESPONSE',
    );
    const fetchMock = responseFor(pageText([order]));
    await expect(
      new LeafWorkOrderMcpReader(endpoint, fetchMock).listIds('764', ''),
    ).rejects.toThrow('INVALID_WORK_ID');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('rejects invalid exact Work Order identifiers before reporting source availability', async () => {
    const fetchMock = responseFor('{}');
    const reader = new LeafWorkOrderMcpReader(endpoint, fetchMock);
    await expect(reader.listIds('0764', null)).rejects.toThrow('INVALID_WORK_ID');
    await expect(reader.readExact(context, '764', 0)).rejects.toThrow('INVALID_WORK_ID');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('reads exact assignees without an end-user session and validates source identity', async () => {
    const text = JSON.stringify({
      status: 'success',
      status_code: 200,
      data: {
        id_work_order: 1016,
        include_deleted: false,
        assignees: [
          {
            id_feedback_assignee: 9,
            id_user: 27,
            name: 'Teow',
            id_group: 764,
            state: 'active',
            reassigned: 0,
          },
        ],
      },
    });
    const fetchMock = responseFor(text);
    const result = await new LeafWorkOrderMcpReader(endpoint, fetchMock).readAssigneesForSystem(
      '764',
      1016,
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).params).toEqual({
      name: 'get_work_order_assignees',
      arguments: { id_work_order: 1016, include_deleted: false },
    });
    expect(result.assignees).toEqual([{ assignmentId: 9, userId: 27, name: 'Teow' }]);
    expect(result.sourcePayload).toBe(text);
    await expect(
      new LeafWorkOrderMcpReader(endpoint, responseFor(text)).readAssigneesForSystem('765', 1016),
    ).rejects.toThrow('WORK_SOURCE_MISMATCH');
    const oldAssignment = text.replace('"reassigned":0', '"reassigned":1');
    await expect(
      new LeafWorkOrderMcpReader(endpoint, responseFor(oldAssignment)).readAssigneesForSystem(
        '764',
        1016,
      ),
    ).rejects.toThrow('INVALID_WORK_RESPONSE');
  });

  test('accepts exact Work Order assignee rows when the source omits Group ID', async () => {
    const text = JSON.stringify({
      status: 'success',
      status_code: 200,
      data: {
        id_work_order: 1016,
        include_deleted: false,
        assignees: [
          {
            id_feedback_assignee: 9,
            id_user: 27,
            name: 'Teow',
            state: 'active',
            reassigned: 0,
          },
        ],
      },
    });
    const reader = new LeafWorkOrderMcpReader(endpoint, responseFor(text));

    const result = await reader.readAssigneesForSystem('764', 1016);
    expect(result.assignees).toEqual([{ assignmentId: 9, userId: 27, name: 'Teow' }]);
  });
});
