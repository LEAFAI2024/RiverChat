import { z } from 'zod';
import { workOrderUsersResponseSchema } from 'librechat-data-provider';
import type { AuthContext, ScopeRequest } from '../foundation/types';
import type { AccessPayload } from '../foundation/permissions';
import type { GroupState } from '../foundation/service';
import {
  WorkOrderService,
  parseWorkOrderList,
  parseWorkOrderDetail,
  parseWorkOrderMutation,
  parseWorkOrderCategories,
  parseWorkOrderUsers,
  parseWorkOrderAssignees,
} from './service';
import { hasPermission } from '../foundation/permissions';
import { authorizeWorkOrderSubmit } from './permissions';
import { FoundationError } from '../foundation/types';
import { LeafRemoteClient } from '../mcp/tools';

const owner: AuthContext = {
  tenantId: 'test',
  riverUserId: 'native',
  leafUserId: '41',
  sessionId: 'session',
};
const orderFixture = {
  id_work_order: 1016,
  id_group: 764,
  title: 'Fixture inspection',
  status: 'pending',
  priority: 'normal',
  ticket_number: 50321,
  severity: 'high',
  source: 'resident_portal',
  created_by_name: 'System',
  content: 'Inspect the fixture',
  entry_date: '2026-10-07 09:30:00',
  date: null,
  due_date: null,
  id_category: '0',
  sub_id_category: '98',
  id_asset: '24',
  id_location: 51,
  scope: 'Block A, Level 5',
  arrival_time: '2026-10-14 10:15:00',
  deployment_date: '2026-10-14',
  comment: 'Technician checked the ceiling; moisture remains.',
  summary: 'Awaiting contractor follow-up.',
  sub_status: 'awaiting_contractor',
  lastupdate: '2026-10-15 16:00:00',
  status_last_update: '2026-10-15 15:45:00',
  in_progress_date: '2026-10-14 10:00:00',
  in_progress_by_id_user: '41',
  acknowledged_by_id_user: null,
  completed_by_id_user: null,
  resolved_by_id_user: null,
  acknowledged_date: null,
  completed_date: null,
  resolved_date: null,
};
const summary = JSON.stringify({ item: orderFixture });
const listPage = (items: object[], total = items.length, nextCursor: string | null = null) =>
  JSON.stringify({
    items,
    next_cursor: nextCursor,
    has_more: nextCursor !== null,
    snapshot_at: '2026-10-16T00:00:00Z',
    total,
  });
const endpoint = 'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools';
const categoryFixture = {
  id_main_category: 8,
  id_group: 0,
  category_name: 'Fixture main category',
  is_obsolete: 0,
  subcategories: [
    {
      id_sub_category: 98,
      id_main_category: 8,
      id_group: 0,
      category_name: 'Fixture child category',
      is_obsolete: 0,
    },
  ],
};
const userFixture = {
  id_user: 42,
  legalname: 'Fixture candidate',
  email: 'fixture@example.invalid',
  phonenumber: 'fixture private contact',
  roles: [{ id_role: 7, role_name: 'Fixture role' }],
};
const assignmentFixture = (assignees: object[] = []) =>
  JSON.stringify({
    status: 'success',
    status_code: 200,
    message: 'Fixture assignment response',
    data: { id_work_order: 1016, include_deleted: false, assignees },
  });
const sourceAccess = (): AccessPayload => ({
  user_id: 41,
  group_id: 764,
  packages: [
    {
      package_id: 1,
      package_code: 'PKG_PMS',
      package_name: 'PMS',
      roles: [{ id: 1, role_code: 'TEST_ROLE', role_name: 'Test role' }],
      modules: [],
    },
  ],
});

function harness(responses: string[], refreshSnapshot = jest.fn(async () => true)) {
  const requests: Array<{ name: string; arguments: object }> = [];
  const fetchExternal = Object.assign(
    async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = z
        .object({
          id: z.string(),
          params: z.object({ name: z.string(), arguments: z.record(z.unknown()) }),
        })
        .parse(JSON.parse(String(init?.body)));
      requests.push(request.params);
      const text = responses.shift();
      if (text === undefined) throw new Error('Unexpected external request');
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { content: [{ type: 'text', text }] },
        }),
      );
    },
    { preconnect: fetch.preconnect },
  );
  const payload = sourceAccess();
  const groups: GroupState[] = [
    {
      groupId: '764',
      name: 'Fixture Group',
      roles: [],
      state: 'FRESH',
      lastError: null,
      snapshot: {
        payload,
        version: 'v1',
        payloadHash: 'test',
        capturedAt: new Date().toISOString(),
      },
    },
  ];
  const createScope = jest.fn(async (_owner: AuthContext, _input: ScopeRequest) => ({
    scopeId: 's',
    type: 'single' as const,
    groupIds: ['764'],
    snapshotVersions: [{ groupId: '764', version: 'v1' }],
    expiresAt: new Date().toISOString(),
  }));
  const refresh = jest.fn(async () => ({
    success: true,
    reason: 'high-risk' as const,
    requestId: 'fixture',
    groups: [{ groupId: '764', success: true, version: 'v1' }],
  }));
  const context = jest.fn(async () => owner);
  const service = new WorkOrderService(
    new LeafRemoteClient(
      endpoint,
      'https://doc.leaf.com.my/api/ai/sop/mcp',
      () => undefined,
      fetchExternal,
    ),
    { createScope, listGroups: async () => groups },
    { refresh, context },
    refreshSnapshot,
  );
  return { service, requests, groups, createScope, refresh, payload, refreshSnapshot };
}

describe('WorkOrders source parser and real remote client with external HTTP fixtures', () => {
  test('validates the live Group page envelope and preserves source pagination metadata', async () => {
    const second = { ...orderFixture, id_work_order: 1017 };
    const { service, requests } = harness([listPage([orderFixture, second])]);
    const result = await service.list(owner, '764', { status: 'pending', priority: 'normal' });
    expect(result).toMatchObject({
      groupId: '764',
      completeness: 'source_limited',
      limit: 5000,
      returnedCount: 2,
    });
    expect(result.orders).toHaveLength(2);
    expect(result.orders[0]).not.toHaveProperty('content');
    expect(result.orders[0]).not.toHaveProperty('categoryId');
    expect(result).toMatchObject({ total: 2, hasMore: false, nextCursor: null });
    expect(result.sourceReadAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(requests).toEqual([
      {
        name: 'get_work_orders',
        arguments: { id_group: 764, limit: 5000, status: 'pending', priority: 'normal' },
      },
    ]);
  });

  test('preserves source entry, start, and due date-time fields in Work Order list records', () => {
    const datedOrder = {
      ...orderFixture,
      entry_date: '2026-10-07 09:30:00',
      date: '2026-10-08 10:15:00',
      due_date: '2026-10-09 16:45:00',
    };

    expect(parseWorkOrderList([listPage([datedOrder])], '764').orders[0]).toMatchObject({
      entryDate: datedOrder.entry_date,
      date: datedOrder.date,
      dueDate: datedOrder.due_date,
    });
  });

  test('passes the exact source cursor to the next list request', async () => {
    const second = { ...orderFixture, id_work_order: 1017 };
    const { service, requests } = harness([
      listPage([orderFixture], 2, 'opaque-source-cursor'),
      listPage([second], 2),
    ]);
    const firstPage = await service.list(owner, '764', {});
    expect(firstPage).toMatchObject({ hasMore: true, nextCursor: 'opaque-source-cursor' });
    const nextPage = await service.list(owner, '764', { cursor: firstPage.nextCursor });
    expect(nextPage.orders).toMatchObject([{ id: 1017 }]);
    expect(nextPage).toMatchObject({ hasMore: false, nextCursor: null, total: 2 });
    expect(requests).toEqual([
      { name: 'get_work_orders', arguments: { id_group: 764, limit: 5000 } },
      {
        name: 'get_work_orders',
        arguments: { id_group: 764, limit: 5000, cursor: 'opaque-source-cursor' },
      },
    ]);
  });

  test('rejects a continuation cursor that does not advance the current page', async () => {
    const { service, requests } = harness([listPage([orderFixture], 2, 'same-cursor')]);
    await expect(service.list(owner, '764', { cursor: 'same-cursor' })).rejects.toThrow(
      'WORK_ORDER_SOURCE_INVALID',
    );
    expect(requests).toHaveLength(1);
  });

  test('preserves an explicit null cursor exactly as published', async () => {
    const { service, requests } = harness([listPage([orderFixture])]);
    await service.list(owner, '764', { cursor: null });
    expect(requests[0]).toEqual({
      name: 'get_work_orders',
      arguments: { id_group: 764, limit: 5000, cursor: null },
    });
  });

  test('validates the source page envelope and rejects malformed continuation metadata', () => {
    expect(parseWorkOrderList([listPage([orderFixture])], '764').orders).toEqual([
      expect.objectContaining({ id: 1016, groupId: '764', title: 'Fixture inspection' }),
    ]);
    for (const messages of [
      [],
      [''],
      ['[]'],
      ['No results'],
      [listPage([orderFixture]), listPage([orderFixture])],
      [listPage([{ ...orderFixture, id_group: 765 }])],
      [listPage([orderFixture, orderFixture])],
      [listPage([orderFixture], 1, '')],
      [JSON.stringify({ items: [orderFixture], has_more: true, next_cursor: null })],
      ['Error: source failed'],
    ]) {
      expect(() => parseWorkOrderList(messages, '764')).toThrow();
    }
  });

  test('list rejects malformed or incomplete source items', () => {
    for (const source of [
      listPage([{ ...orderFixture, title: '' }]),
      listPage([{ ...orderFixture, id_work_order: null }]),
      listPage([{ ...orderFixture, id_group: 765 }]),
    ]) {
      expect(() => parseWorkOrderList([source], '764')).toThrow();
    }
  });

  test('exact full requires source-backed content and creation date', () => {
    const { content: _content, ...missingContent } = orderFixture;
    const { entry_date: _entryDate, ...missingEntryDate } = orderFixture;
    for (const item of [
      missingContent,
      missingEntryDate,
      { ...orderFixture, id_category: 'unsafe' },
    ]) {
      expect(() => parseWorkOrderDetail(JSON.stringify({ item }), '764', 1016)).toThrow(
        'WORK_ORDER_SOURCE_INVALID',
      );
    }
    expect(parseWorkOrderDetail(summary, '764', 1016)).toMatchObject({
      content: 'Inspect the fixture',
      entryDate: '2026-10-07 09:30:00',
      ticketNumber: '50321',
      severity: 'high',
      source: 'resident_portal',
      date: null,
      dueDate: null,
      categoryId: 0,
      subcategoryId: 98,
      assetId: 24,
      locationId: 51,
      scope: 'Block A, Level 5',
      arrivalTime: '2026-10-14 10:15:00',
      deploymentDate: '2026-10-14',
      comment: 'Technician checked the ceiling; moisture remains.',
      summary: 'Awaiting contractor follow-up.',
      subStatus: 'awaiting_contractor',
      lastUpdatedAt: '2026-10-15 16:00:00',
      statusLastUpdatedAt: '2026-10-15 15:45:00',
      inProgressAt: '2026-10-14 10:00:00',
      inProgressByUserId: 41,
      acknowledgedAt: null,
      acknowledgedByUserId: null,
      completedAt: null,
      completedByUserId: null,
      resolvedAt: null,
      resolvedByUserId: null,
    });
    const {
      date: _date,
      due_date: _dueDate,
      id_category: _category,
      sub_id_category: _subcategory,
      ...withoutOptional
    } = orderFixture;
    const record = parseWorkOrderDetail(JSON.stringify({ item: withoutOptional }), '764', 1016);
    expect(record).not.toHaveProperty('date');
    expect(record).not.toHaveProperty('dueDate');
    expect(record).not.toHaveProperty('categoryId');
    expect(record).not.toHaveProperty('subcategoryId');

    const uncategorized = parseWorkOrderDetail(
      JSON.stringify({ item: { ...orderFixture, id_category: null, sub_id_category: null } }),
      '764',
      1016,
    );
    expect(uncategorized).not.toHaveProperty('categoryId');
    expect(uncategorized).not.toHaveProperty('subcategoryId');
  });

  test('preserves a source subtask reference without inventing its parent', () => {
    for (const id of [6655, '6655']) {
      expect(
        parseWorkOrderDetail(
          JSON.stringify({ item: { ...orderFixture, ai_subtasks_id: id } }),
          '764',
          1016,
        ),
      ).toMatchObject({ sourceSubtaskId: 6655 });
    }
    expect(parseWorkOrderDetail(summary, '764', 1016)).not.toHaveProperty('sourceSubtaskId');
    expect(
      parseWorkOrderDetail(
        JSON.stringify({ item: { ...orderFixture, ai_subtasks_id: null } }),
        '764',
        1016,
      ),
    ).toMatchObject({ sourceSubtaskId: null });
    for (const id of ['invalid', '9007199254740992', -1]) {
      expect(() =>
        parseWorkOrderDetail(
          JSON.stringify({ item: { ...orderFixture, ai_subtasks_id: id } }),
          '764',
          1016,
        ),
      ).toThrow('WORK_ORDER_SOURCE_INVALID');
    }
  });

  test.each(['invalid', '9007199254740992'])(
    'rejects malformed or unsafe source subcategory ID %s',
    (subcategoryId) => {
      expect(() =>
        parseWorkOrderDetail(
          JSON.stringify({ item: { ...orderFixture, sub_id_category: subcategoryId } }),
          '764',
          1016,
        ),
      ).toThrow('WORK_ORDER_SOURCE_INVALID');
    },
  );

  test('reads and returns verified exact WorkOrder detail', async () => {
    const { service, requests } = harness([summary]);
    await expect(service.get(owner, '764', '1016')).resolves.toMatchObject({
      groupId: '764',
      completeness: 'full',
      order: {
        id: 1016,
        title: 'Fixture inspection',
        content: 'Inspect the fixture',
        entryDate: '2026-10-07 09:30:00',
      },
    });
    expect(requests).toEqual([
      {
        name: 'get_work_orders',
        arguments: {
          id_group: 764,
          work_order_id: 1016,
          limit: 1,
          include_total: false,
          detail_level: 'full',
        },
      },
    ]);
  });

  test('rejects exact detail from a different Group', async () => {
    const wrongGroup = JSON.stringify({ item: { ...orderFixture, id_group: 765 } });
    const { service, requests } = harness([wrongGroup]);
    await expect(service.get(owner, '764', '1016')).rejects.toThrow('WORK_SOURCE_MISMATCH');
    expect(requests.map((request) => request.name)).toEqual(['get_work_orders']);
  });

  test.each([
    { offset: '1' },
    { limit: '50' },
    { cursor: '' },
    { cursor: 'x'.repeat(4097) },
    { cursor: 1 },
    { cursor: true },
    { status: ['pending'] },
  ])('rejects unsupported filters %j', async (filters) => {
    const { service, requests } = harness([]);
    await expect(service.list(owner, '764', filters)).rejects.toThrow('WORK_ORDER_INVALID_FILTERS');
    expect(requests).toHaveLength(0);
  });

  test.each([
    {},
    { title: '' },
    { title: null },
    { title: 'x', date: '2026-02-30' },
    { title: 'x', id_group: 765 },
    { title: 'x', ai_subtasks_id: 1 },
    { title: 'x', photo_size: 5 },
  ])('blocks malformed/unsupported creation %j before external reads', async (body) => {
    const { service, requests, refresh } = harness([]);
    await expect(service.submit(owner, '764', body)).rejects.toThrow();
    expect(requests).toHaveLength(0);
    expect(refresh).not.toHaveBeenCalled();
  });

  test('manual submit refreshes authority and sends no synthesized fields', async () => {
    const { service, requests, refresh, refreshSnapshot } = harness([
      '{"success":true,"id_work_order":1165}',
    ]);
    expect(await service.submit(owner, '764', { title: 'User entered title' })).toEqual({
      submitted: true,
      sourceMessage: 'Work Order change was confirmed by the source.',
      workOrderId: 1165,
      snapshotRefreshed: true,
    });
    expect(refresh).toHaveBeenCalledWith(owner, 'high-risk', expect.any(String));
    expect(refreshSnapshot).toHaveBeenCalledWith(owner, '764', 1165);
    expect(requests).toEqual([
      { name: 'create_work_order', arguments: { id_group: 764, title: 'User entered title' } },
    ]);
    expect(
      hasPermission(sourceAccess(), { moduleCode: 'MODULE__PMS', capability: 'execute' }),
    ).toBe(false);
  });

  test('accepts the observedAt envelope for a successful write response', async () => {
    const { service, requests, refreshSnapshot } = harness([
      '{"success":true,"id_work_order":1165}',
    ]);
    await expect(service.submit(owner, '764', { title: 'User entered title' })).resolves.toEqual({
      submitted: true,
      sourceMessage: 'Work Order change was confirmed by the source.',
      workOrderId: 1165,
      snapshotRefreshed: true,
    });
    expect(requests).toHaveLength(1);
    expect(refreshSnapshot).toHaveBeenCalledWith(owner, '764', 1165);
  });

  test('reports confirmed PMS write separately when exact snapshot refresh fails', async () => {
    const refreshSnapshot = jest.fn().mockResolvedValue(false);
    const { service } = harness(['{"success":true,"id_work_order":1165}'], refreshSnapshot);

    await expect(service.submit(owner, '764', { title: 'User entered title' })).resolves.toEqual({
      submitted: true,
      sourceMessage: 'Work Order change was confirmed by the source.',
      workOrderId: 1165,
      snapshotRefreshed: false,
      snapshotRefreshError: 'WORK_ORDER_SNAPSHOT_REFRESH_FAILED',
    });
    expect(refreshSnapshot).toHaveBeenCalledTimes(2);
    expect(refreshSnapshot).toHaveBeenCalledWith(owner, '764', 1165);
  });

  test('retries a failed exact snapshot read without repeating the PMS mutation', async () => {
    const refreshSnapshot = jest.fn().mockRejectedValueOnce(new Error('TEMPORARY_READ_FAILURE'));
    refreshSnapshot.mockResolvedValueOnce(true);
    const { service, requests } = harness(
      ['{"success":true,"id_work_order":1165}'],
      refreshSnapshot,
    );

    await expect(
      service.submit(owner, '764', { title: 'User entered title' }),
    ).resolves.toMatchObject({
      submitted: true,
      workOrderId: 1165,
      snapshotRefreshed: true,
    });
    expect(refreshSnapshot).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(1);
  });

  test('uses the requested exact ID to refresh an updated Work Order when PMS omits it', async () => {
    const refreshSnapshot = jest.fn(async () => true);
    const { service } = harness([summary, '{"success":true}'], refreshSnapshot);

    await expect(
      service.submit(owner, '764', { status: 'in_progress' }, '1016'),
    ).resolves.toMatchObject({
      workOrderId: 1016,
      snapshotRefreshed: true,
    });
    expect(refreshSnapshot).toHaveBeenCalledWith(owner, '764', 1016);
  });

  test('does not claim snapshot refresh for a created Work Order without a returned ID', async () => {
    const refreshSnapshot = jest.fn(async () => true);
    const { service } = harness(['{"success":true}'], refreshSnapshot);

    await expect(
      service.submit(owner, '764', { title: 'User entered title' }),
    ).resolves.toMatchObject({
      submitted: true,
      snapshotRefreshed: false,
      snapshotRefreshError: 'WORK_ORDER_ID_NOT_RETURNED',
    });
    expect(refreshSnapshot).not.toHaveBeenCalled();
  });

  test.each([undefined, '1016'])(
    'rejects due dates before dates for create/update %s before any external request',
    async (workOrderId) => {
      const { service, requests, refresh } = harness([]);
      await expect(
        service.submit(
          owner,
          '764',
          {
            title: 'Fixture',
            date: '2026-10-07',
            due_date: '2026-10-06',
          },
          workOrderId,
        ),
      ).rejects.toThrow('WORK_ORDER_INVALID_INPUT');
      expect(requests).toHaveLength(0);
      expect(refresh).not.toHaveBeenCalled();
    },
  );

  test.each([
    { date: '2026-10-07', due_date: '2026-10-07' },
    { date: '2026-10-07', due_date: '2026-10-08' },
    { date: null, due_date: '2026-10-06' },
    { date: '2026-10-07', due_date: '' },
    { due_date: '2026-10-06' },
  ])(
    'accepts ordered dates or explicit blank/absent counterparts without synthesizing values %j',
    async (dates) => {
      const { service, requests } = harness(['{"success":true}']);
      expect(await service.submit(owner, '764', { title: 'Fixture', ...dates })).toMatchObject({
        submitted: true,
        snapshotRefreshed: false,
        snapshotRefreshError: 'WORK_ORDER_ID_NOT_RETURNED',
      });
      expect(requests[0].arguments).toEqual({ id_group: 764, title: 'Fixture', ...dates });
    },
  );

  test.each([{ disabled: 'submit' as const }, { disabled: ['submit'] as Array<'submit'> }])(
    'source EDIT restriction blocks update before ownership reads or writes %j',
    async ({ disabled }) => {
      const { service, payload, requests, refresh } = harness([]);
      payload.packages[0].modules = [
        {
          id: 1,
          code: 'MODULE__PMS',
          name: 'PMS',
          actions: { disabled: 'all' },
          submodules: [
            {
              id: 2,
              code: 'SUBMODULE__PMS__MANAGE_WORK_ORDER',
              name: 'Manage Work Order',
              actions: { disabled: '' },
              categories: [],
              features: [
                {
                  id: 501,
                  code: 'FEATURE__PMS__MANAGE_WORK_ORDER__EDIT',
                  name: 'Edit',
                  actions: { disabled },
                },
              ],
            },
          ],
        },
      ];
      await expect(service.submit(owner, '764', { title: 'Fixture' }, '1016')).rejects.toThrow(
        'WORK_ORDER_SUBMIT_DENIED',
      );
      expect(refresh).toHaveBeenCalledTimes(1);
      expect(requests).toHaveLength(0);
      expect(() =>
        authorizeWorkOrderSubmit(payload, '41', '764', 'create', ['title']),
      ).not.toThrow();
    },
  );

  test('PATCH remains blocked before dispatch when exact ownership preflight is invalid', async () => {
    const { service, requests } = harness(['{}']);
    await expect(
      service.submit(owner, '764', { content: null, due_date: '' }, '1016'),
    ).rejects.toMatchObject({ code: 'INVALID_WORK_RESPONSE' });
    expect(requests.map((request) => request.name)).toEqual(['get_work_orders']);
  });

  test.each([{ id_category: 7 }, { photo_url: 'https://example.org/photo.jpg' }, {}])(
    'rejects unsupported or empty PATCH %j',
    async (body) => {
      const { service, requests } = harness([]);
      await expect(service.submit(owner, '764', body, '1016')).rejects.toThrow();
      expect(requests).toHaveLength(0);
    },
  );

  test('category ownership verification prevents a create write', async () => {
    const { service, requests } = harness(['[{"id_main_category":7,"id_group":765}]']);
    await expect(
      service.submit(owner, '764', { title: 'Fixture', id_category: 7 }),
    ).rejects.toThrow('WORK_CATEGORY_SCOPE_NOT_VERIFIED');
    expect(requests.map((request) => request.name)).toEqual(['get_main_category']);
  });

  test('new refresh version and fresh membership are mandatory', async () => {
    const { service, requests, groups } = harness([]);
    if (groups[0].snapshot) groups[0].snapshot.version = 'old';
    await expect(service.submit(owner, '764', { title: 'Fixture' })).rejects.toThrow(
      'WORK_ORDER_AUTH_REFRESH_FAILED',
    );
    expect(requests).toHaveLength(0);
  });

  test('read denial stops every external call', async () => {
    const { service, requests, createScope } = harness([]);
    createScope.mockRejectedValue(new FoundationError('PERMISSION_DENIED'));
    await expect(service.list(owner, '764', {})).rejects.toThrow('PERMISSION_DENIED');
    expect(requests).toHaveLength(0);
  });

  test('arbitrary success-looking text stays uncertain', () => {
    expect(() => parseWorkOrderMutation(['Work order created successfully'])).toThrow(
      'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
    );
    expect(() => parseWorkOrderMutation(['{"success":true,"error":"failed"}'])).toThrow(
      'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
    );
  });

  test('does not return source response content after explicit JSON success', async () => {
    const source =
      '{"success":true,"message":"private source detail","id_work_order":1165,"metadata":{"revision":2}}';
    const { service, requests } = harness([source]);
    const result = await service.submit(owner, '764', { title: 'Fixture' });
    expect(result).toEqual({
      submitted: true,
      sourceMessage: 'Work Order change was confirmed by the source.',
      workOrderId: 1165,
      snapshotRefreshed: true,
    });
    expect(JSON.stringify(result)).not.toContain('private source detail');
    expect(requests).toHaveLength(1);
  });

  test('does not expose an unverified source response in the mutation error', () => {
    const source = '{"success":false,"message":"private source detail"}';

    try {
      parseWorkOrderMutation([source]);
      throw new Error('Expected source response to remain unverified');
    } catch (error) {
      expect(error).toMatchObject({
        code: 'WORK_ORDER_WRITE_OUTCOME_UNKNOWN',
        sourceMessage: 'The source response could not be verified.',
      });
      expect(JSON.stringify(error)).not.toContain('private source detail');
    }
  });

  test.each([
    '{"success":true,"ok":false}',
    '{"success":true,"isError":true}',
    '{"success":true,"errors":["failed"]}',
  ])('contradictory JSON flags are not trusted success: %s', (source) => {
    expect(() => parseWorkOrderMutation([source])).toThrow('WORK_ORDER_WRITE_OUTCOME_UNKNOWN');
  });
});

describe('dedicated source disabled-only submit policy', () => {
  function payload(disabled: '' | 'all' | 'submit' | Array<'all' | 'submit'>) {
    const source = sourceAccess();
    source.packages[0].modules = [
      {
        id: 1,
        code: 'MODULE__PMS',
        name: 'PMS',
        actions: { disabled: 'all' },
        submodules: [
          {
            id: 2,
            code: 'SUBMODULE__PMS__MANAGE_WORK_ORDER',
            name: 'WorkOrders',
            actions: { disabled: '' },
            features: [],
            categories: [
              {
                id: 3,
                code: 'CATEGORY__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER',
                name: 'Create',
                actions: { disabled: '' },
                features: [
                  {
                    id: 4,
                    code: 'FEATURE__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER__TITLE',
                    name: 'Title',
                    actions: { disabled },
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    return source;
  }
  test.each(['', 'all', []] as const)(
    'allows confirmed scalar consent / no restriction %j',
    (disabled) => {
      const source = payload(typeof disabled === 'string' ? disabled : [...disabled]);
      expect(() =>
        authorizeWorkOrderSubmit(source, '41', '764', 'create', ['title']),
      ).not.toThrow();
    },
  );
  test.each(['submit', ['submit'], ['all']] as const)(
    'blocks source submit restriction and unconfirmed array %j',
    (disabled) => {
      const source = payload(typeof disabled === 'string' ? disabled : [...disabled]);
      expect(() => authorizeWorkOrderSubmit(source, '41', '764', 'create', ['title'])).toThrow(
        'WORK_ORDER_SUBMIT_DENIED',
      );
    },
  );
  test('checks identity and ancestor restrictions without global execution permission', () => {
    const source = payload('');
    source.packages[0].modules[0].actions.disabled = 'submit';
    expect(() => authorizeWorkOrderSubmit(source, '41', '764', 'update', ['content'])).toThrow(
      'WORK_ORDER_SUBMIT_DENIED',
    );
    expect(() => authorizeWorkOrderSubmit(source, 'other', '764', 'create', ['title'])).toThrow(
      'ACCESS_IDENTITY_MISMATCH',
    );
    expect(hasPermission(source, { moduleCode: 'MODULE__PMS', capability: 'execute' })).toBe(false);
  });
});

describe('official category options and assignee integration', () => {
  test('options use actual nested categories and scoped candidate tool, without private contacts', async () => {
    const { service, requests, createScope } = harness([
      JSON.stringify([categoryFixture]),
      JSON.stringify([userFixture]),
    ]);
    const categories = await service.categories(owner, '764');
    const users = await service.users(owner, '764');
    expect(categories).toMatchObject({
      groupId: '764',
      categories: [
        {
          id: 8,
          groupId: '0',
          name: 'Fixture main category',
          subcategories: [
            { id: 98, mainCategoryId: 8, groupId: '0', name: 'Fixture child category' },
          ],
        },
      ],
    });
    expect(users).toMatchObject({
      groupId: '764',
      completeness: 'source_limited',
      limit: 200,
      users: [
        {
          id: 42,
          name: 'Fixture candidate',
          email: 'fixture@example.invalid',
          roles: [{ id: 7, name: 'Fixture role' }],
        },
      ],
    });
    expect(users.users[0]).toHaveProperty('email', 'fixture@example.invalid');
    expect(users.users[0]).not.toHaveProperty('phonenumber');
    expect(users).not.toHaveProperty('total');
    expect(requests).toEqual([
      {
        name: 'get_main_category',
        arguments: { id_group: 764, include_global: true, include_obsolete: false },
      },
      {
        name: 'get_users_by_group',
        arguments: { id_group: 764, for_work_order_assignee: 1, limit: 200 },
      },
    ]);
    expect(createScope).toHaveBeenCalledTimes(2);
  });

  test('accepts explicit JSON empty options, not fabricated options from arbitrary text', () => {
    expect(parseWorkOrderCategories(['[]'], '764')).toEqual([]);
    expect(parseWorkOrderUsers(['[]'])).toEqual([]);
    expect(() => parseWorkOrderCategories(['No categories'], '764')).toThrow(
      'WORK_ORDER_SOURCE_INVALID',
    );
    expect(() => parseWorkOrderUsers(['No users'])).toThrow('WORK_ORDER_SOURCE_INVALID');
  });

  test.each([
    { ...categoryFixture, id_group: 765 },
    { ...categoryFixture, subcategories: [{ ...categoryFixture.subcategories[0], id_group: 765 }] },
    {
      ...categoryFixture,
      subcategories: [{ ...categoryFixture.subcategories[0], id_main_category: 9 }],
    },
  ])('rejects category/child resource mismatch %j', (category) => {
    expect(() => parseWorkOrderCategories([JSON.stringify([category])], '764')).toThrow(
      'WORK_ORDER_SOURCE_MISMATCH',
    );
  });

  test.each([
    { ...categoryFixture, category_name: '' },
    { ...categoryFixture, is_obsolete: 1 },
    { ...categoryFixture, subcategories: null },
    {
      ...categoryFixture,
      subcategories: [{ ...categoryFixture.subcategories[0], is_obsolete: 1 }],
    },
    {
      ...categoryFixture,
      subcategories: [categoryFixture.subcategories[0], categoryFixture.subcategories[0]],
    },
  ])('rejects malformed or obsolete categories without fallback %j', (category) => {
    expect(() => parseWorkOrderCategories([JSON.stringify([category])], '764')).toThrow(
      'WORK_ORDER_SOURCE_INVALID',
    );
  });

  test('duplicate main IDs and missing category children fail', () => {
    expect(() =>
      parseWorkOrderCategories([JSON.stringify([categoryFixture, categoryFixture])], '764'),
    ).toThrow('WORK_ORDER_SOURCE_INVALID');
    expect(() =>
      parseWorkOrderCategories(
        ['[{"id_main_category":8,"id_group":0,"category_name":"x","is_obsolete":0}]'],
        '764',
      ),
    ).toThrow('WORK_ORDER_SOURCE_INVALID');
  });

  test.each([
    { users: [{ ...userFixture, legalname: null }] },
    { users: [{ ...userFixture, legalname: '' }] },
    { users: [{ ...userFixture, id_user: 0 }] },
    { users: [{ ...userFixture, roles: null }] },
    { users: [userFixture, userFixture] },
  ])('candidate required fields and unique IDs fail closed %j', ({ users }) => {
    expect(() => parseWorkOrderUsers([JSON.stringify(users)])).toThrow('WORK_ORDER_SOURCE_INVALID');
  });

  test('options feature denial prevents either external metadata read', async () => {
    const { service, requests, createScope } = harness([]);
    createScope.mockRejectedValue(new FoundationError('PERMISSION_DENIED'));
    await expect(service.categories(owner, '764')).rejects.toThrow('PERMISSION_DENIED');
    await expect(service.users(owner, '764')).rejects.toThrow('PERMISSION_DENIED');
    expect(requests).toHaveLength(0);
  });

  test.each(['category', 'assign'] as const)(
    'denied %s feature cannot block the independently permitted section',
    async (denied) => {
      const { service, requests, createScope } = harness([JSON.stringify([userFixture])]);
      createScope.mockImplementation(async (_owner, input) => {
        const feature = input.permission.featureCode;
        if (
          denied === 'category' &&
          feature === 'FEATURE__PMS__MANAGE_WORK_ORDER__WORK_ORDER_CATEGORY'
        )
          throw new FoundationError('PERMISSION_DENIED');
        return {
          scopeId: 's',
          type: 'single',
          groupIds: ['764'],
          snapshotVersions: [{ groupId: '764', version: 'v1' }],
          expiresAt: new Date().toISOString(),
        };
      });
      if (denied === 'assign') {
        await expect(service.users(owner, '764')).resolves.toMatchObject({ users: [{ id: 42 }] });
        expect(createScope).toHaveBeenCalledWith(
          owner,
          expect.objectContaining({
            permission: expect.objectContaining({
              featureCode:
                'FEATURE__PMS__MANAGE_WORK_ORDER__MANAGE_WORK_ORDER_WO_LIST_AND_EXECUTION',
            }),
          }),
        );
        expect(requests.map((request) => request.name)).toEqual(['get_users_by_group']);
        return;
      }
      await expect(service.categories(owner, '764')).rejects.toThrow('PERMISSION_DENIED');
      expect((await service.users(owner, '764')).users).toHaveLength(1);
      expect(requests.map((request) => request.name)).toEqual(['get_users_by_group']);
    },
  );

  test('assignee read stops on an invalid exact WorkOrder detail response', async () => {
    const { service, requests } = harness(['{}']);
    await expect(service.assignees(owner, '764', '1016')).rejects.toThrow('INVALID_WORK_RESPONSE');
    expect(requests.map((request) => request.name)).toEqual(['get_work_orders']);
  });

  test('opaque source rows are preserved without guessed user/name mapping', () => {
    const row = { source_field: 'Synthetic unmapped row', source_nested: { value: 42 } };
    expect(parseWorkOrderAssignees([assignmentFixture([row])], '764', 1016)).toEqual([row]);
  });

  test.each([
    assignmentFixture().replace('"id_work_order":1016', '"id_work_order":999'),
    assignmentFixture().replace('"include_deleted":false', '"include_deleted":true'),
    assignmentFixture().replace('"status":"success"', '"status":"error"'),
    assignmentFixture().replace('"status_code":200', '"status_code":500'),
    '{"status":"success","status_code":200,"message":"x","data":{"id_work_order":1016,"include_deleted":false}}',
  ])('malformed/negative assignment envelope fails %s', (source) => {
    expect(() => parseWorkOrderAssignees([source], '764', 1016)).toThrow(
      'WORK_ORDER_SOURCE_INVALID',
    );
  });

  test.each([{ id_work_order: 999 }, { nested: { id_group: 765 } }])(
    'opaque source rows cannot smuggle conflicting resource identities %j',
    (row) => {
      expect(() => parseWorkOrderAssignees([assignmentFixture([row])], '764', 1016)).toThrow(
        'WORK_ORDER_SOURCE_MISMATCH',
      );
    },
  );

  test('assignment is blocked before candidate lookup when exact WorkOrder detail is invalid', async () => {
    const { service, requests } = harness(['{}']);
    await expect(
      service.assign(owner, '764', '1016', { user_ids: [42], mode: 'replace' }),
    ).rejects.toMatchObject({ code: 'INVALID_WORK_RESPONSE' });
    expect(requests.map((request) => request.name)).toEqual(['get_work_orders']);
  });

  test.each([
    {},
    { user_ids: [], mode: 'replace' },
    { user_ids: [42, 42], mode: 'replace' },
    { user_ids: [0], mode: 'replace' },
    { user_ids: [42], mode: 'unknown' },
    { user_ids: [42] },
    { user_ids: [42], mode: 'replace', by_id_user: 99 },
    { user_ids: [42], mode: 'replace', parent_id_feedback_assignee: 9 },
  ])('invalid manual assignment %j never refreshes or dispatches', async (body) => {
    const { service, requests, refresh } = harness([]);
    await expect(service.assign(owner, '764', '1016', body)).rejects.toThrow(
      'WORK_ORDER_INVALID_INPUT',
    );
    expect(requests).toHaveLength(0);
    expect(refresh).not.toHaveBeenCalled();
  });

  test('the 51st displayed candidate can be assigned after exact WorkOrder and Group membership checks', async () => {
    const users = Array.from({ length: 51 }, (_, index) => ({
      ...userFixture,
      id_user: 42 + index,
    }));
    const { service, requests } = harness([
      JSON.stringify(users),
      summary,
      JSON.stringify(users),
      JSON.stringify({ success: true, id_work_order: 1016 }),
    ]);
    const candidates = await service.users(owner, '764');
    expect(candidates.users[50].id).toBe(92);
    await expect(
      service.assign(owner, '764', '1016', { user_ids: [92], mode: 'replace' }),
    ).resolves.toMatchObject({ submitted: true, workOrderId: 1016 });
    expect(requests.map((request) => request.name)).toEqual([
      'get_users_by_group',
      'get_work_orders',
      'get_users_by_group',
      'assign_work_order_assignees',
    ]);
  });

  test('service and shared response validator both reject unexpected more than 200 candidates', async () => {
    const users = Array.from({ length: 201 }, (_, index) => ({
      ...userFixture,
      id_user: 42 + index,
    }));
    await expect(harness([JSON.stringify(users)]).service.users(owner, '764')).rejects.toThrow(
      'WORK_ORDER_SOURCE_INVALID',
    );
    expect(
      workOrderUsersResponseSchema.safeParse({
        groupId: '764',
        sourceReadAt: new Date().toISOString(),
        completeness: 'source_limited',
        limit: 200,
        users: users.map((user) => ({
          id: user.id_user,
          name: user.legalname,
          roles: user.roles.map((role) => ({ id: role.id_role, name: role.role_name })),
        })),
      }).success,
    ).toBe(false);
  });

  test('group-scoped employees can assign without Assign User/Edit feature flags', () => {
    const source = sourceAccess();
    source.packages[0].modules = [
      {
        id: 1,
        code: 'MODULE__PMS',
        name: 'PMS',
        actions: { disabled: '' },
        submodules: [
          {
            id: 2,
            code: 'SUBMODULE__PMS__MANAGE_WORK_ORDER',
            name: 'Work orders',
            actions: { disabled: '' },
            features: [
              {
                id: 501,
                code: 'FEATURE__PMS__MANAGE_WORK_ORDER__EDIT',
                name: 'Edit',
                actions: { disabled: 'submit' },
              },
            ],
            categories: [
              {
                id: 3,
                code: 'CATEGORY__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER',
                name: 'Create',
                actions: { disabled: '' },
                features: [
                  {
                    id: 518,
                    code: 'FEATURE__PMS__MANAGE_WORK_ORDER__CREATE_NEW_WORK_ORDER__ASSIGN_USER',
                    name: 'Assign User',
                    actions: { disabled: 'submit' },
                  },
                ],
              },
            ],
          },
        ],
      },
    ];
    expect(() =>
      authorizeWorkOrderSubmit(source, '41', '764', 'assign', ['user_ids']),
    ).not.toThrow();
    expect(() => authorizeWorkOrderSubmit(source, 'other', '764', 'assign', ['user_ids'])).toThrow(
      'ACCESS_IDENTITY_MISMATCH',
    );
    expect(() => authorizeWorkOrderSubmit(source, '41', '765', 'assign', ['user_ids'])).toThrow(
      'ACCESS_IDENTITY_MISMATCH',
    );
    expect(() => authorizeWorkOrderSubmit(source, '41', '764', 'assign', ['content'])).toThrow(
      'WORK_ORDER_UNSUPPORTED_FIELD',
    );
  });
});
