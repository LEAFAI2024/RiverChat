import axios from 'axios';
import { searchWorkOrders } from './data-service';

const fixture = () => ({
  groupId: '764',
  query: 'leak & ceiling',
  scope: 'authorized_group_system_captures',
  completeness: 'captured_work_orders',
  sourceCompleteness: 'not_established',
  syncStatus: { lastAttemptStatus: 'partial', lastAttemptAt: null, lastCompletedAt: null },
  orders: [
    {
      kind: 'work_order',
      id: 1201,
      groupId: '764',
      title: 'Fixture leak',
      status: 'pending',
      priority: 'high',
      createdBy: 'Fixture requester',
      sourceReadAt: '2026-10-26T12:00:00.000Z',
    },
  ],
  page: { limit: 25, offset: 0, total: 1, hasMore: false, snapshotToken: 'a'.repeat(64) },
});

describe('typed Work Order search transport', () => {
  afterEach(() => jest.restoreAllMocks());
  test('encodes text, uses the Work Order route, and preserves capture provenance', async () => {
    const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: fixture() });
    const result = await searchWorkOrders('764', { query: '  leak & ceiling ' });
    expect(get).toHaveBeenCalledWith(
      '/api/auth/leaf/work-orders/764/search?query=leak%20%26%20ceiling&limit=25&offset=0',
      expect.any(Object),
    );
    expect(result.orders[0]).toMatchObject({ kind: 'work_order', id: 1201 });
    expect(result.sourceCompleteness).toBe('not_established');
  });
  test.each(['group', 'row-group', 'kind', 'query', 'page', 'duplicate', 'missing-row'])(
    'rejects mismatched %s identity or pagination',
    async (defect) => {
      const body = fixture();
      if (defect === 'missing-row') body.orders = [];
      if (defect === 'group') body.groupId = '765';
      if (defect === 'row-group') body.orders[0].groupId = '765';
      if (defect === 'kind') body.orders[0].kind = 'task';
      if (defect === 'query') body.query = 'different';
      if (defect === 'page') body.page.offset = 25;
      if (defect === 'duplicate') {
        body.orders.push(body.orders[0]);
        body.page.total = 2;
      }
      jest.spyOn(axios, 'get').mockResolvedValue({ data: body });
      await expect(searchWorkOrders('764', { query: 'leak & ceiling' })).rejects.toThrow();
    },
  );
  test.each([
    { total: 0, offset: 0, limit: 2, count: 0 },
    { total: 3, offset: 0, limit: 2, count: 2 },
    { total: 3, offset: 2, limit: 2, count: 1 },
    { total: 3, offset: 4, limit: 2, count: 0 },
  ])('validates exact page cardinality for %j', async ({ total, offset, limit, count }) => {
    const body = fixture();
    body.page = {
      total,
      offset,
      limit,
      hasMore: offset + limit < total,
      snapshotToken: 'a'.repeat(64),
    };
    body.orders = Array.from({ length: count }, (_, index) => ({
      ...fixture().orders[0],
      id: 1201 + index,
    }));
    jest.spyOn(axios, 'get').mockResolvedValue({ data: body });
    await expect(
      searchWorkOrders('764', {
        query: body.query,
        offset,
        limit,
        ...(offset > 0 ? { snapshotToken: body.page.snapshotToken } : {}),
      }),
    ).resolves.toEqual(body);
    if (count > 0) {
      body.orders.pop();
      await expect(
        searchWorkOrders('764', {
          query: body.query,
          offset,
          limit,
          ...(offset > 0 ? { snapshotToken: body.page.snapshotToken } : {}),
        }),
      ).rejects.toThrow('WORK_ORDER_SOURCE_INVALID');
    }
  });
  test('invalid query never sends a request and network failure never becomes an empty list', async () => {
    const get = jest.spyOn(axios, 'get').mockRejectedValue(new Error('Fixture transport failure'));
    await expect(searchWorkOrders('764', { query: ' ' })).rejects.toThrow();
    expect(get).not.toHaveBeenCalled();
    await expect(searchWorkOrders('764', { query: 'leak' })).rejects.toThrow(
      'Fixture transport failure',
    );
  });
});
