import { workOrderSearchResponseSchema } from 'librechat-data-provider';
import type { SystemWorkSyncStatus, WorkSqlRow } from '../work/system-sync';
import type { AuthContext } from '../foundation/types';
import { workOrderReadPermission } from './permissions';
import { FoundationError } from '../foundation/types';
import { WorkOrderSearchService } from './search';

const owner: AuthContext = {
  tenantId: 'fixture-tenant',
  riverUserId: 'fixture-native',
  leafUserId: '41',
  sessionId: 'fixture-session',
};
const observedAt = '2026-10-26T12:00:00.000Z';

function order(
  id: number,
  title: string,
  content: string | null,
  status = 'pending',
  assignees: WorkSqlRow['assignees'] = [{ assignmentId: id, userId: 41, name: 'Fixture user' }],
): WorkSqlRow {
  return {
    source: 'work_orders',
    id,
    groupId: '764',
    title,
    status,
    entryDate: '2026-10-26',
    sourceReadAt: observedAt,
    assignees,
    sourceJson: JSON.stringify({
      item: {
        id_work_order: id,
        id_group: 764,
        title,
        content,
        status,
        priority: 'high',
        created_by_name: 'Fixture requester',
        entry_date: '2026-10-26',
      },
    }),
  };
}

function harness(rows: WorkSqlRow[]) {
  const createScope = jest.fn(async () => ({
    scopeId: 'fixture-scope',
    type: 'single' as const,
    groupIds: ['764'],
    snapshotVersions: [{ groupId: '764', version: 'fixture-v1' }],
    expiresAt: observedAt,
  }));
  const read = jest.fn(async () => ({
    rows,
    sourceCompleteness: 'not_established' as const,
    syncStatus: {
      lastAttemptStatus: 'partial',
      lastAttemptAt: observedAt,
      lastCompletedAt: null,
    } as SystemWorkSyncStatus,
  }));
  return { service: new WorkOrderSearchService({ createScope }, read), createScope, read };
}

describe('Work Order keyword search over verified Group captures', () => {
  test('retains the source subtask reference in the authorized work order list', async () => {
    const row = order(1201, 'Fixture', null);
    const payload = JSON.parse(row.sourceJson);
    payload.item.ai_subtasks_id = 6655;
    row.sourceJson = JSON.stringify(payload);
    const { service } = harness([row]);
    const response = await service.search(owner, '764', {});
    expect(workOrderSearchResponseSchema.parse(response).orders[0]).toMatchObject({
      id: 1201,
      sourceSubtaskId: 6655,
    });
  });
  test('matches title and content case-insensitively with typed identity and truthful freshness', async () => {
    const { service, createScope, read } = harness([
      order(1202, 'Inspect fixture', 'Repair LEAK in ceiling'),
      order(1201, 'Leak follow-up', null),
      order(1203, 'Unrelated fixture', null),
    ]);
    const first = await service.search(owner, '764', { query: '  LeAk ', limit: 1 });
    const result = await service.search(owner, '764', {
      query: '  LeAk ',
      limit: 1,
      offset: 1,
      snapshotToken: first.page.snapshotToken,
    });
    expect(createScope).toHaveBeenCalledWith(owner, {
      type: 'single',
      groupIds: ['764'],
      permission: workOrderReadPermission,
    });
    expect(read).toHaveBeenCalledWith(owner, '764', 'fixture-v1', undefined, true);
    expect(result).toMatchObject({
      groupId: '764',
      query: 'LeAk',
      completeness: 'captured_work_orders',
      scope: 'authorized_group_system_captures',
      sourceCompleteness: 'not_established',
      assignment: 'mine',
      assignmentCompleteness: 'not_established',
      page: { total: 2, limit: 1, offset: 1, hasMore: false },
      syncStatus: { lastAttemptStatus: 'partial', lastCompletedAt: null },
      orders: [{ kind: 'work_order', id: 1201, groupId: '764', sourceReadAt: observedAt }],
    });
    expect(result.orders[0]).not.toHaveProperty('content');
    expect(result).not.toHaveProperty('tasks');
  });

  test('numeric query is exact ID, and percent/underscore/quotes remain literal text', async () => {
    const { service, read } = harness([
      order(1201, 'Fixture', null),
      order(12010, "Fixture 100%_'", null),
    ]);
    expect((await service.search(owner, '764', { query: '1201' })).orders.map((o) => o.id)).toEqual(
      [1201],
    );
    expect(read).toHaveBeenCalledWith(owner, '764', 'fixture-v1', 1201, true);
    expect((await service.search(owner, '764', { query: "%_'" })).orders.map((o) => o.id)).toEqual([
      12010,
    ]);
    expect((await service.search(owner, '764', { query: "' OR 1=1" })).orders).toEqual([]);
  });

  test('rejects a later page if the source changes or no token was supplied', async () => {
    const rows = [order(1201, 'Leak', null), order(1202, 'Leak', null)];
    const { service } = harness(rows);
    const first = await service.search(owner, '764', { query: 'leak', limit: 1 });
    await expect(service.search(owner, '764', { query: 'leak', offset: 1 })).rejects.toThrow(
      'WORK_ORDER_SEARCH_SNAPSHOT_CHANGED',
    );
    rows.shift();
    await expect(
      service.search(owner, '764', {
        query: 'leak',
        offset: 1,
        snapshotToken: first.page.snapshotToken,
      }),
    ).rejects.toThrow('WORK_ORDER_SEARCH_SNAPSHOT_CHANGED');
  });

  test('rejects a later page when sync status changes without row changes', async () => {
    const rows = [order(1201, 'Leak', null), order(1202, 'Leak', null)];
    const { service, read } = harness(rows);
    const first = await service.search(owner, '764', { query: 'leak', limit: 1 });
    read.mockResolvedValueOnce({
      rows,
      sourceCompleteness: 'not_established',
      syncStatus: { lastAttemptStatus: 'failed', lastAttemptAt: observedAt, lastCompletedAt: null },
    });
    await expect(
      service.search(owner, '764', {
        query: 'leak',
        offset: 1,
        snapshotToken: first.page.snapshotToken,
      }),
    ).rejects.toThrow('WORK_ORDER_SEARCH_SNAPSHOT_CHANGED');
  });

  test('rejects a mismatched authorized snapshot before reading Work Orders', async () => {
    const { service, createScope, read } = harness([]);
    createScope.mockResolvedValue({
      scopeId: 'fixture-scope',
      type: 'single',
      groupIds: ['764'],
      snapshotVersions: [{ groupId: '765', version: 'fixture-v1' }],
      expiresAt: observedAt,
    });
    await expect(service.search(owner, '764', { query: 'fixture' })).rejects.toThrow(
      'WORK_SCOPE_CHANGED',
    );
    expect(read).not.toHaveBeenCalled();
  });
  test('denied Group/read permission prevents snapshot access', async () => {
    const { service, createScope, read } = harness([]);
    createScope.mockRejectedValue(new FoundationError('PERMISSION_DENIED'));
    await expect(service.search(owner, '765', { query: 'fixture' })).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(read).not.toHaveBeenCalled();
  });

  test.each([
    { query: 'x'.repeat(201) },
    { query: 'fixture', limit: 51 },
    { query: 'fixture', offset: -1 },
    { query: 'fixture', offset: 0.5 },
    { query: 'fixture', groupId: '765' },
  ])('rejects malformed input before auth or storage: %j', async (input) => {
    const { service, createScope, read } = harness([]);
    await expect(service.search(owner, '764', input)).rejects.toMatchObject({
      code: 'WORK_ORDER_INVALID_FILTERS',
    });
    expect(createScope).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  });

  test('defaults to current-user unresolved Work Orders and permits an explicit all view', async () => {
    const rows = [
      order(1201, 'Assigned open', null),
      order(1202, 'Other open', null, 'pending', []),
      order(1203, 'Assigned closed', null, 'completed'),
    ];
    const { service } = harness(rows);
    const mine = await service.search(owner, '764', {});
    expect(mine.assignment).toBe('mine');
    expect(mine.orders.map((record) => record.id)).toEqual([1201]);
    const all = await service.search(owner, '764', { assignment: 'all' });
    expect(all.orders.map((record) => record.id)).toEqual([1203, 1202, 1201]);
  });

  test.each(['0', '764x', '9007199254740992'])('rejects invalid Group %s', async (groupId) => {
    const { service, read } = harness([]);
    await expect(service.search(owner, groupId, { query: 'fixture' })).rejects.toMatchObject({
      code: 'INVALID_WORK_ID',
    });
    expect(read).not.toHaveBeenCalled();
  });

  test.each(['tasks', 'wrong-group', 'wrong-payload', 'duplicate', 'bad-time'])(
    'fails closed for %s source',
    async (defect) => {
      const row = order(1201, 'Fixture', null);
      if (defect === 'tasks') row.source = 'tasks';
      if (defect === 'wrong-group') row.groupId = '765';
      if (defect === 'wrong-payload') row.sourceJson = order(1202, 'Fixture', null).sourceJson;
      if (defect === 'bad-time') row.sourceReadAt = 'invalid';
      const { service } = harness(defect === 'duplicate' ? [row, row] : [row]);
      const expectedCode =
        defect === 'wrong-payload' ? 'WORK_ORDER_SOURCE_MISMATCH' : 'WORK_ORDER_SEARCH_ROW_INVALID';
      await expect(service.search(owner, '764', { query: 'fixture' })).rejects.toMatchObject({
        code: expectedCode,
      });
    },
  );

  test('distinguishes malformed source details from stored row mismatches', async () => {
    const malformed = order(1201, 'Fixture', null);
    malformed.sourceJson = 'not-json';
    const malformedHarness = harness([malformed]);
    await expect(
      malformedHarness.service.search(owner, '764', { query: 'fixture' }),
    ).rejects.toMatchObject({ code: 'WORK_ORDER_SEARCH_DETAIL_INVALID' });

    const mismatch = order(1201, 'Fixture', null);
    mismatch.title = 'Different normalized title';
    const mismatchHarness = harness([mismatch]);
    await expect(
      mismatchHarness.service.search(owner, '764', { query: 'fixture' }),
    ).rejects.toMatchObject({ code: 'WORK_ORDER_SEARCH_ROW_MISMATCH' });
  });

  test('searches Work Orders with an explicit null subcategory ID', async () => {
    const row = order(1201, 'Security access restriction briefing', 'Block A access');
    row.sourceJson = JSON.stringify({
      item: {
        id_work_order: row.id,
        id_group: 764,
        title: row.title,
        content: 'Block A access',
        status: row.status,
        priority: 'high',
        created_by_name: 'Fixture requester',
        entry_date: '2026-10-26',
        id_category: 2,
        sub_id_category: null,
      },
    });
    const { service } = harness([row]);
    await expect(
      service.search(owner, '764', { query: 'Security access' }),
    ).resolves.toMatchObject({
      orders: [{ id: 1201, title: 'Security access restriction briefing' }],
    });
  });

  test('does not hide read failure as zero results', async () => {
    const { service, read } = harness([]);
    read.mockRejectedValue(new Error('Fixture operational failure'));
    await expect(service.search(owner, '764', { query: 'fixture' })).rejects.toThrow(
      'Fixture operational failure',
    );
  });
});
