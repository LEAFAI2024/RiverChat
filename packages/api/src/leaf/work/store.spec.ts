import type { Pool } from 'pg';
import type { LeafFoundation } from '../foundation/service';
import type { AuthContext } from '../foundation/types';
import { LeafWorkStore, type ExactWorkOrderCapture } from './store';
import { hash } from '../foundation/service';

const context: AuthContext = {
  tenantId: 'tenant-a',
  riverUserId: 'river-a',
  leafUserId: 'leaf-a',
  sessionId: 'session-a',
};
function canonicalHashInput(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error('TEST_VALUE_NOT_JSON');
    return serialized;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalHashInput).join(',')}]`;
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalHashInput(record[key])}`)
    .join(',')}}`;
}
const canonicalHash = (value: unknown): string => hash(canonicalHashInput(value));
const source = (
  task: object,
  subtasks: object[] = [],
  sourceReadAt = new Date('2026-09-30T00:00:00Z'),
  assignedAdmin = { id_user: 27 },
) => ({
  sourceTool: 'get_ai_task_details' as const,
  sourceReadAt,
  sourcePayload: { ai_tasks: task, ai_subtasks: subtasks, assigned_admin: assignedAdmin },
  task,
  subtasks,
});
const task = {
  ai_tasks_id: 2061,
  id_group: 764,
  name: 'Water leak',
  status: 'pending',
  source_content: 'original source is preserved',
};
const workOrderSource = (
  overrides: Partial<ExactWorkOrderCapture> = {},
): ExactWorkOrderCapture => ({
  requestedGroupId: '764',
  requestedWorkOrderId: '1142',
  sourceGroupId: 764,
  sourceWorkOrderId: 1142,
  sourceIdentity: 'synthetic-source-a',
  sourceTool: 'synthetic-work-order-detail',
  sourcePayload: JSON.stringify({ opaque: { sourceDefined: true }, rows: [1, 2] }),
  sourceReadAt: new Date('2026-10-01T00:00:00Z'),
  ...overrides,
});

function fixture() {
  const query = jest.fn(
    async (sql: string, values?: unknown[]): Promise<{ rows: object[]; rowCount: number }> => {
      if (sql.includes('FROM unnest($1::text[])')) {
        const payloads = (values?.[0] as string[]) ?? [];
        return {
          rows: payloads.map((value) => ({
            payload_bytes: Buffer.byteLength(JSON.stringify(JSON.parse(value) as unknown), 'utf8'),
          })),
          rowCount: payloads.length,
        };
      }
      if (sql.includes('SELECT i.leaf_user_id')) {
        const groupIds = Array.isArray(values?.[3]) ? (values[3] as string[]) : ['764'];
        return {
          rows: groupIds.map((group_id) => ({
            group_id,
            leaf_user_id: 'leaf-a',
            expires_at: new Date('2027-01-01'),
            session_revoked_at: null as Date | null,
            membership_revoked_at: null as Date | null,
            status: 'ready',
            version: 'version-a',
            captured_at: new Date(),
          })),
          rowCount: groupIds.length,
        };
      }
      if (sql.includes('SELECT (SELECT COUNT(*)::text FROM matching) AS total_count'))
        return {
          rows: [
            {
              total_count: '0',
              candidate_count: '0',
              page_bytes: '0',
              has_excess_subtasks: false,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes('AS total_count') && sql.includes('AS response_bytes'))
        return { rows: [{ total_count: '0', response_bytes: '0' }], rowCount: 1 };
      if (sql.includes('SELECT COUNT(*)::text AS total FROM latest c'))
        return { rows: [{ total: '0' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    },
  );
  const connection = { query, release: jest.fn() };
  const pool = { connect: jest.fn().mockResolvedValue(connection), query } as unknown as Pool;
  const createScope = jest
    .fn()
    .mockImplementation(
      async (
        _context: AuthContext,
        request: { type: 'single' | 'all-group'; groupIds: string[] },
      ) => ({
        scopeId: 'scope-a',
        type: request.type,
        groupIds: request.groupIds,
        snapshotVersions: request.groupIds
          .filter((groupId) => groupId !== '765')
          .map((groupId) => ({ groupId, version: 'version-a' })),
      }),
    );
  const foundation = { createScope } as unknown as LeafFoundation;
  return { store: new LeafWorkStore(pool, foundation), query, createScope };
}

test('authorized SQL snapshot uses one repeatable-read transaction through export', async () => {
  const { store, query } = fixture();
  await expect(store.withAuthorizedGroupRead(context, '764', async () => 'exported')).resolves.toBe(
    'exported',
  );
  expect(query.mock.calls.some(([sql]) => sql === 'BEGIN ISOLATION LEVEL REPEATABLE READ')).toBe(
    true,
  );
  expect(query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true);
});

test('feature-authorized snapshot version remains fenced through the actual Group read', async () => {
  const { store, query } = fixture();
  const read = jest.fn(async () => 'exported');
  await expect(store.withAuthorizedGroupRead(context, '764', read, 'version-a')).resolves.toBe(
    'exported',
  );
  expect(read).toHaveBeenCalledTimes(1);
  expect(query.mock.calls.some(([sql]) => sql === 'COMMIT')).toBe(true);
});

test('rejects a newer module-only authorization after Work Order feature access was revoked', async () => {
  const { store, query, createScope } = fixture();
  createScope.mockResolvedValue({
    scopeId: 'new-module-scope',
    type: 'single',
    groupIds: ['764'],
    snapshotVersions: [{ groupId: '764', version: 'version-b' }],
  });
  const read = jest.fn(async () => 'must not read');
  await expect(store.withAuthorizedGroupRead(context, '764', read, 'version-a')).rejects.toThrow(
    'WORK_SCOPE_CHANGED',
  );
  expect(read).not.toHaveBeenCalled();
  expect(query).not.toHaveBeenCalled();
});
test('rejects a changed snapshot locked after module authorization before reading Work Orders', async () => {
  const { store, query } = fixture();
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  query.mockResolvedValueOnce({ rows: [], rowCount: 0 });
  query.mockResolvedValueOnce({
    rows: [
      {
        leaf_user_id: context.leafUserId,
        expires_at: new Date('2027-01-01'),
        session_revoked_at: null,
        membership_revoked_at: null,
        status: 'ready',
        version: 'version-b',
        captured_at: new Date(),
      },
    ],
    rowCount: 1,
  });
  const read = jest.fn(async () => 'must not read');
  await expect(store.withAuthorizedGroupRead(context, '764', read, 'version-a')).rejects.toThrow(
    'WORK_SCOPE_CHANGED',
  );
  expect(read).not.toHaveBeenCalled();
  expect(query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
});
function capturedReadFixture(tamper: 'task-source-hash' | 'subtask-hash' | null = null) {
  const base = fixture();
  const taskPayload = {
    ai_tasks_id: 2061,
    id_group: 764,
    name: 'Water leak',
    status: 'pending',
    source_content: 'source',
  };
  const subtaskPayload = { ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 };
  const sourcePayload = {
    ai_tasks: taskPayload,
    ai_subtasks: [subtaskPayload],
    assigned_admin: null,
  };
  const row = {
    capture_id: 'capture-a',
    group_id: '764',
    task_id: 2061,
    name: taskPayload.name,
    status: taskPayload.status,
    house_id: null,
    complaint_id: null,
    task_payload_json: JSON.stringify(taskPayload),
    source_payload_json: JSON.stringify(sourcePayload),
    source_payload_hash: tamper === 'task-source-hash' ? 'tampered' : canonicalHash(sourcePayload),
    source_tool: 'get_ai_task_details',
    source_read_at: new Date('2026-09-30T00:00:00Z'),
    captured_at: new Date('2026-09-30T00:00:01Z'),
    completeness: 'bounded_exact_id',
    subtask_count: 1,
    subtasks_may_be_truncated: false,
    subtasks: [
      {
        subtask_id: 8,
        work_order_id: 1142,
        source_order: 0,
        payload_json: JSON.stringify(subtaskPayload),
        source_payload_hash: tamper === 'subtask-hash' ? 'tampered' : canonicalHash(subtaskPayload),
      },
    ],
  };
  const originalQuery = base.query.getMockImplementation();
  if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
  base.query.mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes('SELECT COUNT(*)::text AS total FROM latest c'))
      return { rows: [{ total: '1' }], rowCount: 1 };
    if (sql.includes('AS response_bytes'))
      return { rows: [{ total_count: '1', response_bytes: '4096' }], rowCount: 1 };
    if (sql.includes('SELECT c.capture_id,c.group_id,c.task_id,c.name,c.status'))
      return { rows: [row], rowCount: 1 };
    return originalQuery(sql, values);
  });
  return base;
}

function workOrderSnapshotFixture(
  overrides: {
    taskPayload?: object;
    taskPayloadJson?: string;
    taskSourcePayloadHash?: string | null;
    subtaskPayloadHash?: string | null;
    pageBytes?: string;
    referenceTotal?: string;
    candidateHistoryCount?: string;
    sourceIdentity?: string;
    sourceTool?: string;
    workOrderPayload?: object;
  } = {},
) {
  const base = fixture();
  const taskPayload = overrides.taskPayload ?? {
    ai_tasks_id: 2061,
    id_group: 764,
    name: 'Water leak',
    status: 'pending',
  };
  const subtaskPayload = { ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 };
  const taskSourcePayload = {
    ai_tasks: {
      ai_tasks_id: 2061,
      id_group: 764,
      name: 'Water leak',
      status: 'pending',
    },
    ai_subtasks: [subtaskPayload],
    assigned_admin: null,
  };
  const workOrderPayload = overrides.workOrderPayload ?? {
    item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: 8 },
    ticket: 1142,
  };
  const hasExactSourceLink =
    taskSourcePayload.ai_tasks.ai_tasks_id === 2061 &&
    taskSourcePayload.ai_tasks.id_group === 764 &&
    taskSourcePayload.ai_subtasks.length === 1 &&
    taskSourcePayload.ai_subtasks[0]?.ai_tasks_id === 2061 &&
    taskSourcePayload.ai_subtasks[0]?.ai_subtasks_id === 8 &&
    taskSourcePayload.ai_subtasks[0]?.id_work_order === 1142;
  const originalQuery = base.query.getMockImplementation();
  if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
  base.query.mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes('FROM leaf_foundation.work_order_captures w'))
      return {
        rows: [
          {
            capture_id: 'wo-capture-a',
            group_id: '764',
            work_order_id: 1142,
            source_identity: overrides.sourceIdentity ?? 'source-a',
            source_tool: overrides.sourceTool ?? 'source-tool-a',
            source_payload_json: JSON.stringify(workOrderPayload),
            source_payload_bytes: Buffer.byteLength(JSON.stringify(workOrderPayload), 'utf8'),
            source_payload_hash: canonicalHash(workOrderPayload),
            source_read_at: new Date('2026-10-01T00:00:00Z'),
            captured_at: new Date('2026-10-01T00:00:01Z'),
          },
        ],
        rowCount: 1,
      };
    if (sql.includes('AS reference_total'))
      return {
        rows: [
          {
            reference_total: overrides.referenceTotal ?? (hasExactSourceLink ? '1' : '0'),
            candidate_count: overrides.candidateHistoryCount ?? (hasExactSourceLink ? '1' : '0'),
            page_bytes: overrides.pageBytes ?? '100',
            has_excess_subtasks: false,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes('SELECT p.task_capture_id,p.task_id,p.task_source_read_at,'))
      return {
        rows: hasExactSourceLink
          ? [
              {
                task_capture_id: 'task-capture-a',
                task_id: 2061,
                task_source_read_at: new Date('2026-09-30T00:00:00Z'),
                task_payload_json: overrides.taskPayloadJson ?? JSON.stringify(taskPayload),
                task_source_payload_json: JSON.stringify(taskSourcePayload),
                task_source_payload_hash:
                  overrides.taskSourcePayloadHash === undefined
                    ? canonicalHash(taskSourcePayload)
                    : overrides.taskSourcePayloadHash,
                subtask_id: 8,
                subtask_payload_json: JSON.stringify(subtaskPayload),
                subtask_payload_hash:
                  overrides.subtaskPayloadHash === undefined
                    ? canonicalHash(subtaskPayload)
                    : overrides.subtaskPayloadHash,
              },
            ]
          : [],
        rowCount: 1,
      };
    return originalQuery(sql, values);
  });
  return { ...base, taskPayload, taskSourcePayload, subtaskPayload };
}

function workOrderTaskReferenceFixture(
  overrides: {
    taskPayload?: object;
    taskSourcePayload?: object | null;
    taskSourcePayloadHash?: string | null;
    subtaskPayload?: object;
    subtaskPayloadHash?: string | null;
    referenceTotal?: string;
    candidateHistoryCount?: string;
    storedSubtaskCount?: number;
    workOrderPayload?: object;
  } = {},
) {
  const base = fixture();
  const taskPayload = overrides.taskPayload ?? {
    ai_tasks_id: 2061,
    id_group: 764,
    name: 'Water leak',
    status: 'pending',
  };
  const subtaskPayload = overrides.subtaskPayload ?? {
    ai_subtasks_id: 8,
    ai_tasks_id: 2061,
    id_work_order: 1142,
  };
  const taskSourcePayload =
    overrides.taskSourcePayload === undefined
      ? { ai_tasks: taskPayload, ai_subtasks: [subtaskPayload], assigned_admin: null }
      : overrides.taskSourcePayload;
  let sourceHash: string | null;
  if (overrides.taskSourcePayloadHash !== undefined) {
    sourceHash = overrides.taskSourcePayloadHash;
  } else if (taskSourcePayload === null) {
    sourceHash = null;
  } else {
    sourceHash = canonicalHash(taskSourcePayload);
  }
  const subtaskHash =
    overrides.subtaskPayloadHash === undefined
      ? canonicalHash(subtaskPayload)
      : overrides.subtaskPayloadHash;
  const workOrderPayload = overrides.workOrderPayload ?? {
    item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: 8 },
  };
  const taskSourceRecord = taskSourcePayload as {
    ai_tasks?: { ai_tasks_id?: unknown; id_group?: unknown };
    ai_subtasks?: Array<{
      ai_subtasks_id?: unknown;
      ai_tasks_id?: unknown;
      id_work_order?: unknown;
    }>;
  } | null;
  const hasExactWorkOrderSourceLink =
    taskSourceRecord?.ai_tasks?.ai_tasks_id === 2061 &&
    taskSourceRecord.ai_tasks.id_group === 764 &&
    taskSourceRecord.ai_subtasks?.filter(
      (item) =>
        item.ai_subtasks_id === 8 && item.ai_tasks_id === 2061 && item.id_work_order === 1142,
    ).length === 1;
  const originalQuery = base.query.getMockImplementation();
  if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
  base.query.mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes('SELECT source_payload::text AS source_payload_json,source_payload_hash'))
      return {
        rows: [
          {
            source_payload_json: JSON.stringify(workOrderPayload),
            source_payload_hash: canonicalHash(workOrderPayload),
          },
        ],
        rowCount: 1,
      };
    if (sql.includes('SELECT (SELECT COUNT(*)::text FROM matching) AS total_count'))
      return {
        rows: [
          {
            total_count: overrides.referenceTotal ?? (hasExactWorkOrderSourceLink ? '1' : '0'),
            candidate_count:
              overrides.candidateHistoryCount ?? (hasExactWorkOrderSourceLink ? '1' : '0'),
            page_bytes: '1000',
            has_excess_subtasks: false,
          },
        ],
        rowCount: 1,
      };
    if (sql.includes('SELECT c.capture_id,c.group_id,c.task_id'))
      return {
        rows: hasExactWorkOrderSourceLink
          ? [
              {
                capture_id: 'task-capture-a',
                group_id: '764',
                task_id: 2061,
                name: 'Water leak',
                status: 'pending',
                house_id: null,
                complaint_id: null,
                task_payload_json: JSON.stringify(taskPayload),
                source_payload_json: JSON.stringify(taskSourcePayload),
                source_payload_hash: sourceHash,
                source_tool: 'get_ai_task_details',
                source_read_at: new Date('2026-09-30T00:00:00Z'),
                captured_at: new Date('2026-09-30T00:00:01Z'),
                completeness: 'bounded_exact_id',
                subtask_count: overrides.storedSubtaskCount ?? 1,
                subtasks_may_be_truncated: true,
              },
            ]
          : [],
        rowCount: 1,
      };
    if (sql.includes('SELECT s.capture_id,s.subtask_id,s.work_order_id,s.source_order,'))
      return {
        rows: [
          {
            capture_id: 'task-capture-a',
            subtask_id: 8,
            work_order_id: 1142,
            source_order: 0,
            payload_json: JSON.stringify(subtaskPayload),
            source_payload_hash: subtaskHash,
          },
        ],
        rowCount: 1,
      };
    return originalQuery(sql, values);
  });
  return { ...base, taskPayload, taskSourcePayload, subtaskPayload };
}

interface StoredCapture {
  capture_id: string;
  tenant_id: string;
  river_user_id: string;
  leaf_user_id: string;
  group_id: string;
  task_id: number;
  source_payload_hash: string | null;
  source_payload: unknown;
  source_read_at: Date;
  captured_at: Date;
}

function captureFixture() {
  const base = fixture();
  const captures: StoredCapture[] = [];
  const originalQuery = base.query.getMockImplementation();
  if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
  base.createScope.mockImplementation(
    async (_context: AuthContext, request: { groupIds: string[] }) => ({
      scopeId: 'scope-a',
      snapshotVersions: request.groupIds.map((groupId) => ({ groupId, version: 'version-a' })),
    }),
  );
  const leafUserBySession = new Map([
    [hash('session-a'), 'leaf-a'],
    [hash('session-other'), 'leaf-other'],
    [hash('session-b'), 'leaf-b'],
  ]);
  base.query.mockImplementation(async (sql: string, values?: unknown[]) => {
    if (sql.includes('SELECT capture_id,source_payload_hash,source_payload')) {
      const [tenantId, riverUserId, leafUserId, groupId, taskId] = values ?? [];
      const scoped = captures.filter(
        (capture) =>
          capture.tenant_id === tenantId &&
          capture.river_user_id === riverUserId &&
          capture.leaf_user_id === leafUserId &&
          capture.group_id === groupId &&
          capture.task_id === taskId,
      );
      const latest = scoped.sort(
        (left, right) =>
          right.source_read_at.getTime() - left.source_read_at.getTime() ||
          right.captured_at.getTime() - left.captured_at.getTime() ||
          right.capture_id.localeCompare(left.capture_id),
      )[0];
      return {
        rows: latest
          ? [
              {
                capture_id: latest.capture_id,
                source_payload_hash: latest.source_payload_hash,
                source_payload: latest.source_payload,
              },
            ]
          : [],
        rowCount: latest ? 1 : 0,
      };
    }
    if (sql.includes('SELECT i.leaf_user_id')) {
      const riverUserId = String(values?.[1]);
      return {
        rows: [
          {
            leaf_user_id:
              leafUserBySession.get(String(values?.[2])) ?? riverUserId.replace(/^river-/, 'leaf-'),
            expires_at: new Date('2027-01-01'),
            session_revoked_at: null,
            membership_revoked_at: null,
            status: 'ready',
            version: 'version-a',
            captured_at: new Date(),
          },
        ],
        rowCount: 1,
      };
    }
    if (sql.includes('INSERT INTO leaf_foundation.work_task_captures')) {
      const row = values ?? [];
      captures.push({
        capture_id: String(row[0]),
        tenant_id: String(row[1]),
        river_user_id: String(row[2]),
        leaf_user_id: String(row[3]),
        group_id: String(row[4]),
        task_id: Number(row[5]),
        source_payload_hash: String(row[16]),
        source_payload: JSON.parse(String(row[11])) as unknown,
        source_read_at: row[13] as Date,
        captured_at: new Date(Date.UTC(2026, 8, 30, 0, 0, 0, captures.length)),
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.includes('UPDATE leaf_foundation.work_task_captures')) {
      const [tenantId, riverUserId, leafUserId, groupId, taskId, captureId, sourceReadAt] =
        values ?? [];
      const existing = captures.find(
        (capture) =>
          capture.capture_id === captureId &&
          capture.tenant_id === tenantId &&
          capture.river_user_id === riverUserId &&
          capture.leaf_user_id === leafUserId &&
          capture.group_id === groupId &&
          capture.task_id === taskId,
      );
      if (!existing) return { rows: [], rowCount: 0 };
      if ((sourceReadAt as Date).getTime() > existing.source_read_at.getTime())
        existing.source_read_at = sourceReadAt as Date;
      return { rows: [{ capture_id: existing.capture_id }], rowCount: 1 };
    }
    return originalQuery(sql, values);
  });
  return { ...base, captures };
}

describe('LeafWorkStore capture versioning', () => {
  test('reuses an exact payload and advances duplicate source_read_at monotonically', async () => {
    const { store, query, captures } = captureFixture();
    const subtask = { ai_subtasks_id: 5, ai_tasks_id: 2061, id_work_order: 1142 };
    const firstReadAt = new Date('2026-09-30T01:00:00Z');
    const laterReadAt = new Date('2026-09-30T03:00:00Z');
    const captureIds = [
      await store.capture(context, '764', 2061, source(task, [subtask], firstReadAt)),
      await store.capture(context, '764', 2061, source(task, [subtask], laterReadAt)),
      await store.capture(context, '764', 2061, source(task, [subtask], firstReadAt)),
    ];

    expect(captureIds).toEqual([captureIds[0], captureIds[0], captureIds[0]]);
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      source_payload: {
        ai_tasks: task,
        ai_subtasks: [subtask],
        assigned_admin: { id_user: 27 },
      },
      source_read_at: laterReadAt,
    });
    expect(captures[0].captured_at).toEqual(new Date(Date.UTC(2026, 8, 30, 0, 0, 0, 0)));
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_task_captures'),
      ),
    ).toHaveLength(1);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_subtask_captures'),
      ),
    ).toHaveLength(1);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_capture_attempts'),
      ),
    ).toHaveLength(3);
    const refreshes = query.mock.calls.filter(([sql]) =>
      sql.includes('UPDATE leaf_foundation.work_task_captures'),
    );
    expect(refreshes).toHaveLength(2);
    expect(refreshes[0]?.[0]).toContain('source_read_at=GREATEST(source_read_at,$7)');
    expect(refreshes[0]?.[0]).not.toContain('captured_at=');
  });

  test('creates a new immutable snapshot when Task or Subtask source content changes', async () => {
    const { store, query, captures } = captureFixture();
    const originalSubtask = { ai_subtasks_id: 5, ai_tasks_id: 2061, action: 'Inspect' };
    const changedTask = { ...task, status: 'in_progress' };
    const changedSubtask = { ...originalSubtask, action: 'Repair' };
    const firstId = await store.capture(context, '764', 2061, source(task, [originalSubtask]));
    const secondId = await store.capture(
      context,
      '764',
      2061,
      source(changedTask, [changedSubtask], new Date('2026-09-30T01:00:00Z'), { id_user: 28 }),
    );

    expect(secondId).not.toBe(firstId);
    expect(captures).toHaveLength(2);
    expect(captures.map(({ source_payload }) => source_payload)).toEqual([
      {
        ai_tasks: task,
        ai_subtasks: [originalSubtask],
        assigned_admin: { id_user: 27 },
      },
      {
        ai_tasks: changedTask,
        ai_subtasks: [changedSubtask],
        assigned_admin: { id_user: 28 },
      },
    ]);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_task_captures'),
      ),
    ).toHaveLength(2);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_subtask_captures'),
      ),
    ).toHaveLength(2);
    expect(
      query.mock.calls.filter(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_capture_attempts'),
      ),
    ).toHaveLength(2);
  });

  test('deduplicates source payloads when object property order changes', async () => {
    const { store, captures } = captureFixture();
    const firstTask = { ...task };
    const secondTask = {
      source_content: task.source_content,
      status: task.status,
      name: task.name,
      id_group: task.id_group,
      ai_tasks_id: task.ai_tasks_id,
    };
    const firstSubtask = { ai_subtasks_id: 5, ai_tasks_id: 2061, action: 'Inspect' };
    const secondSubtask = { action: 'Inspect', ai_tasks_id: 2061, ai_subtasks_id: 5 };
    const firstId = await store.capture(context, '764', 2061, {
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-09-30T01:00:00Z'),
      task: firstTask,
      subtasks: [firstSubtask],
      sourcePayload: {
        ai_tasks: firstTask,
        ai_subtasks: [firstSubtask],
        assigned_admin: { id_user: 27 },
      },
    });
    const secondId = await store.capture(context, '764', 2061, {
      sourceTool: 'get_ai_task_details',
      sourceReadAt: new Date('2026-09-30T02:00:00Z'),
      task: secondTask,
      subtasks: [secondSubtask],
      sourcePayload: {
        assigned_admin: { id_user: 27 },
        ai_subtasks: [secondSubtask],
        ai_tasks: secondTask,
      },
    });

    expect(secondId).toBe(firstId);
    expect(captures).toHaveLength(1);
  });

  test('deduplicates against latest source read after an older response commits later', async () => {
    const { store, captures, query } = captureFixture();
    const currentTask = { ...task, status: 'in_progress' };
    const currentSubtask = { ai_subtasks_id: 5, ai_tasks_id: 2061, action: 'Current source' };
    const staleTask = { ...task, status: 'pending' };
    const staleSubtask = { ai_subtasks_id: 5, ai_tasks_id: 2061, action: 'Older source' };
    const currentPayload = source(currentTask, [currentSubtask], new Date('2026-09-30T10:00:00Z'));
    const currentId = await store.capture(context, '764', 2061, currentPayload);
    const staleId = await store.capture(
      context,
      '764',
      2061,
      source(staleTask, [staleSubtask], new Date('2026-09-30T09:00:00Z')),
    );

    expect(staleId).not.toBe(currentId);
    const refreshedCurrentId = await store.capture(context, '764', 2061, {
      ...currentPayload,
      sourceReadAt: new Date('2026-09-30T10:30:00Z'),
    });

    expect(refreshedCurrentId).toBe(currentId);
    expect(captures).toHaveLength(2);
    expect(captures.find(({ capture_id }) => capture_id === currentId)?.source_read_at).toEqual(
      new Date('2026-09-30T10:30:00Z'),
    );
    const lookups = query.mock.calls.filter(([sql]) =>
      sql.includes('SELECT capture_id,source_payload_hash,source_payload'),
    );
    expect(lookups.length).toBe(3);
    expect(
      lookups.every(([sql]) =>
        sql.includes(
          'ORDER BY source_read_at DESC,captured_at DESC,capture_id DESC LIMIT 1 FOR UPDATE',
        ),
      ),
    ).toBe(true);
  });

  test('keeps identical payloads separate across LEAF identities, accounts, and Groups', async () => {
    const { store, captures, query } = captureFixture();
    const otherAccount: AuthContext = {
      ...context,
      tenantId: 'tenant-b',
      riverUserId: 'river-b',
      leafUserId: 'leaf-b',
      sessionId: 'session-b',
    };
    const otherGroupTask = { ...task, id_group: 765 };
    const scopes = [
      { context, groupId: '764', task },
      {
        context: { ...context, leafUserId: 'leaf-other', sessionId: 'session-other' },
        groupId: '764',
        task,
      },
      { context: otherAccount, groupId: '764', task },
      { context, groupId: '765', task: otherGroupTask },
    ];
    const captureIds: string[] = [];
    for (const { context: captureContext, groupId, task: captureTask } of scopes) {
      captureIds.push(await store.capture(captureContext, groupId, 2061, source(captureTask)));
      captureIds.push(await store.capture(captureContext, groupId, 2061, source(captureTask)));
    }

    expect(captureIds[0]).toBe(captureIds[1]);
    expect(captureIds[2]).toBe(captureIds[3]);
    expect(captureIds[4]).toBe(captureIds[5]);
    expect(captureIds[6]).toBe(captureIds[7]);
    expect(new Set([captureIds[0], captureIds[2], captureIds[4], captureIds[6]]).size).toBe(4);
    expect(captures).toHaveLength(4);
    const lookups = (query.mock.calls as unknown as [string, unknown[]?][]).filter(([sql]) =>
      sql.includes('SELECT capture_id,source_payload_hash,source_payload'),
    );
    expect(lookups.map(([, values]) => values)).toEqual([
      ['tenant-a', 'river-a', 'leaf-a', '764', 2061],
      ['tenant-a', 'river-a', 'leaf-a', '764', 2061],
      ['tenant-a', 'river-a', 'leaf-other', '764', 2061],
      ['tenant-a', 'river-a', 'leaf-other', '764', 2061],
      ['tenant-b', 'river-b', 'leaf-b', '764', 2061],
      ['tenant-b', 'river-b', 'leaf-b', '764', 2061],
      ['tenant-a', 'river-a', 'leaf-a', '765', 2061],
      ['tenant-a', 'river-a', 'leaf-a', '765', 2061],
    ]);
    expect(lookups[0]?.[0]).toContain(
      'WHERE tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3',
    );
  });
});

describe('LeafWorkStore bounded source validation', () => {
  test('rejects a Task from another Group before writing', async () => {
    const { store, query } = fixture();
    await expect(
      store.capture(context, '764', 2061, source({ ...task, id_group: 1 })),
    ).rejects.toThrow('WORK_SOURCE_MISMATCH');
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects a wrong Task ID and a Subtask with another parent', async () => {
    const { store, query } = fixture();
    await expect(
      store.capture(context, '764', 2061, source({ ...task, ai_tasks_id: 2062 })),
    ).rejects.toThrow('WORK_SOURCE_MISMATCH');
    await expect(
      store.capture(context, '764', 2061, source(task, [{ ai_subtasks_id: 5, ai_tasks_id: 2062 }])),
    ).rejects.toThrow('WORK_SUBTASK_MISMATCH');
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects malformed payloads but accepts Subtask arrays above the removed detail ceiling', async () => {
    const { store, query } = fixture();
    await expect(store.capture(context, '764', 2061, source({ id_group: 764 }))).rejects.toThrow(
      'INVALID_WORK_PAYLOAD',
    );
    expect(query).not.toHaveBeenCalled();
    await expect(
      store.capture(
        context,
        '764',
        2061,
        source(
          task,
          Array.from({ length: 21 }, (_, i) => ({ ai_subtasks_id: i + 1, ai_tasks_id: 2061 })),
        ),
      ),
    ).resolves.toEqual(expect.any(String));
  });

  test('rejects a capture with missing top-level assignee field', async () => {
    const { store, query } = fixture();
    await expect(
      store.capture(context, '764', 2061, {
        ...source(task),
        sourcePayload: { ai_tasks: task, ai_subtasks: [] },
      }),
    ).rejects.toThrow('INVALID_WORK_SOURCE');
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects a registry Task when assigned_admin is missing instead of treating it as null', async () => {
    const { store, query } = fixture();
    await expect(
      store.capture(context, '764', 2061, {
        ...source(task),
        sourceTool: 'list_tasks',
        subtasksComplete: true,
      }),
    ).rejects.toThrow('INVALID_WORK_SOURCE');
    expect(query).not.toHaveBeenCalled();
  });

  test('stores a registry capture with explicit null assignee as complete', async () => {
    const { store, query } = fixture();
    const registryTask = { ...task, assigned_admin: null };
    await store.capture(context, '764', 2061, {
      sourceTool: 'list_tasks',
      sourceReadAt: new Date('2026-09-30T00:00:00Z'),
      task: registryTask,
      subtasks: [],
      subtasksComplete: true,
      sourcePayload: {
        ai_tasks: registryTask,
        ai_subtasks: [],
        assigned_admin: null,
        task_source_tool: 'list_tasks',
        subtask_source_tool: 'list_subtasks',
      },
    });
    const taskInsert = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_task_captures'),
    );
    expect(taskInsert?.[1]?.[15]).toBe(false);
  });

  test('stores original Task and child payloads with bounded provenance', async () => {
    const { store, query } = fixture();
    await store.capture(
      context,
      '764',
      2061,
      source(task, [{ ai_subtasks_id: 5, ai_tasks_id: 2061, id_work_order: 1142 }]),
    );
    const queryCalls = query.mock.calls as unknown as [string, unknown[]?][];
    const statements = queryCalls.map(([sql]) => sql);
    expect(statements.some((sql: string) => sql.includes('work_task_captures'))).toBe(true);
    expect(statements.some((sql: string) => sql.includes('work_subtask_captures'))).toBe(true);
    expect(statements.some((sql: string) => sql.includes('work_capture_attempts'))).toBe(true);
    expect(statements.some((sql: string) => sql.includes("'bounded_exact_id'"))).toBe(true);
    expect(
      queryCalls.some((call) => Array.isArray(call[1]) && call[1].includes(JSON.stringify(task))),
    ).toBe(true);
    const subtaskInsert = queryCalls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_subtask_captures'),
    );
    expect(subtaskInsert?.[0]).toContain('work_order_id,source_order,payload');
    expect(subtaskInsert?.[1]?.[3]).toBe(1142);
    expect(subtaskInsert?.[1]?.[4]).toBe(0);
    const taskInsert = queryCalls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_task_captures'),
    );
    expect(taskInsert?.[1]?.[15]).toBe(true);
  });

  test('rejects a Task payload above the same property cap used by Work Order reference reads', async () => {
    const { store, query } = fixture();
    const oversizedTask = {
      ...task,
      ...Object.fromEntries(Array.from({ length: 10_001 }, (_, index) => [`extra_${index}`, true])),
    };
    const input = source(oversizedTask);
    const stringify = jest.spyOn(JSON, 'stringify');
    const parse = jest.spyOn(JSON, 'parse');

    try {
      await expect(store.capture(context, '764', 2061, input)).rejects.toThrow(
        'INVALID_WORK_PAYLOAD',
      );
      expect(stringify).not.toHaveBeenCalled();
      expect(parse).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
      parse.mockRestore();
    }
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects an oversized Task string before JSON serialization, parsing, or database access', async () => {
    const { store, query } = fixture();
    const oversizedTask = { ...task, source_content: 'x'.repeat(1024 * 1024 + 1) };
    const input = source(oversizedTask);
    const stringify = jest.spyOn(JSON, 'stringify');
    const parse = jest.spyOn(JSON, 'parse');

    try {
      await expect(store.capture(context, '764', 2061, input)).rejects.toThrow(
        'INVALID_WORK_PAYLOAD',
      );
      expect(stringify).not.toHaveBeenCalled();
      expect(parse).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
      parse.mockRestore();
    }
    expect(query).not.toHaveBeenCalled();
  });

  test('accepts an exact 1 MiB Task source payload with multibyte text', async () => {
    const { store, query } = fixture();
    const input = source(task);
    const sourcePayload = {
      ai_tasks: task,
      ai_subtasks: [],
      assigned_admin: { id_user: 27 },
      padding: '',
    };
    const contentBytes = 1024 * 1024 - Buffer.byteLength(JSON.stringify(sourcePayload), 'utf8');
    sourcePayload.padding = `${'é'.repeat(Math.floor(contentBytes / 2))}${
      contentBytes % 2 === 1 ? 'x' : ''
    }`;
    expect(Buffer.byteLength(JSON.stringify(sourcePayload), 'utf8')).toBe(1024 * 1024);
    input.sourcePayload = sourcePayload;

    await expect(store.capture(context, '764', 2061, input)).resolves.toBeTruthy();
    expect(query).toHaveBeenCalled();
  });

  test('preserves a source Work Order value of zero and original Subtask order', async () => {
    const { store, query } = fixture();
    await store.capture(
      context,
      '764',
      2061,
      source(task, [
        { ai_subtasks_id: 5, ai_tasks_id: 2061, id_work_order: 0 },
        { ai_subtasks_id: 6, ai_tasks_id: 2061, id_work_order: null },
      ]),
    );
    const queryCalls = query.mock.calls as unknown as [string, unknown[]?][];
    const inserts = queryCalls.filter(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_subtask_captures'),
    );
    expect(inserts[0]?.[1]?.slice(1, 5)).toEqual([5, 2061, 0, 0]);
    expect(inserts[1]?.[1]?.slice(1, 5)).toEqual([6, 2061, null, 1]);
  });

  test('bootstrap adds safe backfills and keeps identity-less legacy links unreadable', async () => {
    const { store, query } = fixture();
    await store.bootstrap();
    const statements = query.mock.calls.map(([sql]) => sql);
    expect(statements.some((sql) => sql.includes('ADD COLUMN IF NOT EXISTS source_order'))).toBe(
      true,
    );
    expect(statements.some((sql) => sql.includes('source_item.ordinality - 1'))).toBe(true);
    expect(statements.some((sql) => sql.includes("payload->>'id_work_order'='0'"))).toBe(true);
    expect(
      statements.some((sql) => sql.includes('ADD COLUMN IF NOT EXISTS leaf_user_id text')),
    ).toBe(true);
    expect(
      statements.some((sql) =>
        sql.includes('DROP CONSTRAINT IF EXISTS work_conversation_links_pkey'),
      ),
    ).toBe(true);
    expect(statements.some((sql) => sql.includes('WHERE leaf_user_id IS NOT NULL'))).toBe(true);
    expect(statements.some((sql) => sql.includes('WHERE leaf_user_id IS NULL'))).toBe(true);
    expect(statements.some((sql) => sql.includes('subtasks_may_be_truncated=TRUE'))).toBe(true);
    expect(
      statements.some((sql) => sql.includes('ADD COLUMN IF NOT EXISTS source_payload_hash text')),
    ).toBe(true);
    expect(
      statements.some((sql) => sql.includes('DELETE FROM leaf_foundation.work_task_captures')),
    ).toBe(false);
    expect(
      statements.some((sql) => sql.includes('DELETE FROM leaf_foundation.work_conversation_links')),
    ).toBe(false);
    expect(
      statements.some((sql) =>
        sql.includes('CREATE TABLE IF NOT EXISTS leaf_foundation.work_order_captures'),
      ),
    ).toBe(true);
    expect(
      statements.some((sql) =>
        sql.includes('CREATE TABLE IF NOT EXISTS leaf_foundation.work_order_subtask_references'),
      ),
    ).toBe(true);
    expect(
      statements.some((sql) => sql.includes('REFERENCES leaf_foundation.work_task_captures')),
    ).toBe(true);
  });

  test('stores opaque Work Order JSON only after exact requested/source identity verification', async () => {
    const { store, query, createScope } = fixture();
    const input = workOrderSource({
      sourcePayload: ' { "rows":[1,2], "opaque":{"sourceDefined":true} } ',
    });
    const captureId = await store.captureWorkOrder(context, input);

    expect(captureId).toMatch(/^[0-9a-f-]{36}$/i);
    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    const insert = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_order_captures'),
    );
    expect(insert?.[0]).toContain('source_payload,source_payload_hash,source_read_at');
    expect(insert?.[1]?.slice(1, 9)).toEqual([
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      1142,
      'synthetic-source-a',
      'synthetic-work-order-detail',
      JSON.stringify({ opaque: { sourceDefined: true }, rows: [1, 2] }),
    ]);
    const link = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_order_subtask_references'),
    );
    expect(link?.[1]).toEqual(['tenant-a', 'river-a', 'leaf-a', '764', 1142, captureId]);
    expect(link?.[0]).toContain("jsonb_typeof(t.source_payload->'ai_subtasks')='array'");
    expect(link?.[0]).toContain("jsonb_typeof(source_subtask.value->'ai_subtasks_id')='number'");
    expect(link?.[0]).toContain("source_subtask.value->>'id_work_order'=s.work_order_id::text");
  });

  test('only creates Task-side references when Task and Work Order source links match', async () => {
    const { store, query } = fixture();
    await store.capture(
      context,
      '764',
      2061,
      source(task, [{ ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 }]),
    );

    const link = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_order_subtask_references'),
    );
    expect(link?.[0]).toContain("jsonb_typeof(t.source_payload->'ai_subtasks')='array'");
    expect(link?.[0]).toContain("source_subtask.value->>'ai_subtasks_id'=s.subtask_id::text");
    expect(link?.[0]).toContain("source_subtask.value->>'id_work_order'=s.work_order_id::text");
  });

  test('preserves an ID-only Subtask Work Order reference without creating a Work Order snapshot', async () => {
    const { store, query } = fixture();
    await store.capture(
      context,
      '764',
      2061,
      source(task, [{ ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 }]),
    );

    const subtaskInsert = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_subtask_captures'),
    );
    expect(subtaskInsert?.[1]?.slice(1, 4)).toEqual([8, 2061, 1142]);
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_order_captures'),
      ),
    ).toBe(false);
  });

  test('accepts an exact UTF-8 byte-boundary JSON string and stores its canonical payload', async () => {
    const { store, query } = fixture();
    const canonical = '{"value":"é"}';
    const sourcePayload = `${canonical}${' '.repeat(1024 * 1024 - Buffer.byteLength(canonical, 'utf8'))}`;
    expect(Buffer.byteLength(sourcePayload, 'utf8')).toBe(1024 * 1024);

    await store.captureWorkOrder(context, workOrderSource({ sourcePayload }));

    const insert = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_order_captures'),
    );
    expect(insert?.[1]?.[8]).toBe(canonical);
  });

  test('accepts Work Order payload at the shared maximum JSON depth', async () => {
    const { store, query } = fixture();
    let nested: unknown = 'leaf';
    for (let depth = 0; depth < 62; depth += 1) nested = { child: nested };
    const sourcePayload = JSON.stringify({ nested });

    await store.captureWorkOrder(context, workOrderSource({ sourcePayload }));

    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_order_captures'),
      ),
    ).toBe(true);
  });

  test.each([
    ['decimal fraction', '0.1', '0.1'],
    ['exact decimal', '1.25', '1.25'],
    ['decimal scale', '1.2500', '1.25'],
    ['exponent notation', '1e3', '1000'],
    ['large positive exponent balanced by fractional scale', `0.${'0'.repeat(10_000)}1e10001`, '1'],
    ['large negative exponent balanced by integer scale', `1${'0'.repeat(10_001)}e-10001`, '1'],
  ])('preserves round-trippable JSON number %s', async (_label, token, canonicalNumber) => {
    const { store, query } = fixture();
    const sourcePayload = `{"amount":${token},"note":"1e-4000 is text"}`;
    await store.captureWorkOrder(context, workOrderSource({ sourcePayload }));

    const insert = query.mock.calls.find(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.work_order_captures'),
    );
    expect(insert?.[1]?.[8]).toBe(`{"amount":${canonicalNumber},"note":"1e-4000 is text"}`);
  });

  test.each([
    ['rounded decimal', '{"amount":0.10000000000000001}'],
    ['unsafe integer', '{"amount":9007199254740993}'],
    ['underflow', '{"amount":1e-4000}'],
    ['overflow', '{"amount":1e4000}'],
    ['negative zero', '{"amount":-0}'],
  ])('rejects %s JSON number before parsing or database access', async (_label, sourcePayload) => {
    const { store, query } = fixture();
    const input = workOrderSource({ sourcePayload });
    const parse = jest.spyOn(JSON, 'parse');
    try {
      await expect(store.captureWorkOrder(context, input)).rejects.toThrow('INVALID_WORK_SOURCE');
      expect(parse).not.toHaveBeenCalledWith(sourcePayload);
    } finally {
      parse.mockRestore();
    }
    expect(query).not.toHaveBeenCalled();
  });

  test.each<[string, Partial<ExactWorkOrderCapture>]>([
    ['requested Group mismatch', { requestedGroupId: '765' }],
    ['source Group mismatch', { sourceGroupId: '765' }],
    ['requested Work Order mismatch', { requestedWorkOrderId: '1143' }],
    ['source Work Order mismatch', { sourceWorkOrderId: 1143 }],
  ])('rejects %s before authorization or database access', async (_label, overrides) => {
    const { store, query, createScope } = fixture();
    await expect(store.captureWorkOrder(context, workOrderSource(overrides))).rejects.toThrow(
      'WORK_SOURCE_MISMATCH',
    );
    expect(createScope).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  test.each<[string, Partial<ExactWorkOrderCapture>]>([
    ['zero Group', { requestedGroupId: '0' }],
    ['non-canonical Group', { requestedGroupId: '0764' }],
    ['whitespace Group', { requestedGroupId: ' 764' }],
    ['zero Work Order', { requestedWorkOrderId: '0', sourceWorkOrderId: 0 }],
    ['unsafe source Work Order', { sourceWorkOrderId: Number.MAX_SAFE_INTEGER + 1 }],
  ])('rejects %s as an invalid exact identifier', async (_label, overrides) => {
    const { store, query } = fixture();
    await expect(store.captureWorkOrder(context, workOrderSource(overrides))).rejects.toThrow(
      'INVALID_WORK_ID',
    );
    expect(query).not.toHaveBeenCalled();
  });

  test.each<[string, Partial<ExactWorkOrderCapture>]>([
    ['missing source identity', { sourceIdentity: undefined }],
    ['missing source tool', { sourceTool: undefined }],
    ['oversized source identity', { sourceIdentity: 'i'.repeat(257) }],
    ['oversized source tool', { sourceTool: 't'.repeat(129) }],
    ['missing source time', { sourceReadAt: undefined }],
    ['invalid source time', { sourceReadAt: new Date('invalid') }],
    ['missing payload', { sourcePayload: undefined }],
    ['null payload', { sourcePayload: null }],
    ['invalid JSON text payload', { sourcePayload: 'not-an-object' }],
    ['number payload', { sourcePayload: 42 }],
    ['boolean payload', { sourcePayload: true }],
    ['serialized root array payload', { sourcePayload: '[]' }],
    ['array payload', { sourcePayload: [{ opaque: true }] }],
    ['non-JSON payload', { sourcePayload: { invalid: undefined } }],
    [
      'excessively nested payload',
      {
        sourcePayload: (() => {
          let nested: object = { value: true };
          for (let depth = 0; depth < 66; depth += 1) nested = { nested };
          return JSON.stringify(nested);
        })(),
      },
    ],
  ])('fails closed for %s', async (_label, overrides) => {
    const { store, query } = fixture();
    const input = workOrderSource(overrides as Partial<ExactWorkOrderCapture>);
    if (overrides.sourceIdentity === undefined)
      delete (input as Partial<ExactWorkOrderCapture>).sourceIdentity;
    if (overrides.sourceTool === undefined)
      delete (input as Partial<ExactWorkOrderCapture>).sourceTool;
    if (overrides.sourceReadAt === undefined)
      delete (input as Partial<ExactWorkOrderCapture>).sourceReadAt;
    if (overrides.sourcePayload === undefined)
      delete (input as Partial<ExactWorkOrderCapture>).sourcePayload;
    await expect(store.captureWorkOrder(context, input)).rejects.toThrow('INVALID_WORK_SOURCE');
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects over-limit serialized Work Order bytes before parsing or database access', async () => {
    const { store, query } = fixture();
    const sourcePayload = ' '.repeat(1024 * 1024 + 1);
    const parse = jest.spyOn(JSON, 'parse');
    try {
      await expect(
        store.captureWorkOrder(context, workOrderSource({ sourcePayload })),
      ).rejects.toThrow('WORK_PAYLOAD_TOO_LARGE');
      expect(parse).not.toHaveBeenCalledWith(sourcePayload);
    } finally {
      parse.mockRestore();
    }
    expect(query).not.toHaveBeenCalled();
  });

  test('stops parsed JSON property traversal at its cap before canonicalization or database access', async () => {
    const { store, query } = fixture();
    const fields = Array.from({ length: 10_001 }, (_, index) => `"key-${index}":0`);
    const sourcePayload = `{${fields.join(',')}}`;
    expect(Buffer.byteLength(sourcePayload, 'utf8')).toBeLessThan(1024 * 1024);
    const input = workOrderSource({ sourcePayload });
    const stringify = jest.spyOn(JSON, 'stringify');
    try {
      await expect(store.captureWorkOrder(context, input)).rejects.toThrow(
        'WORK_PAYLOAD_TOO_LARGE',
      );
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }

    expect(query).not.toHaveBeenCalled();
  });

  test('rejects object payloads with symbol properties before JSON serialization', async () => {
    const { store, query } = fixture();
    const sourcePayload = { title: 'Repair valve' };
    Object.defineProperty(sourcePayload, Symbol('unsupported'), {
      enumerable: true,
      value: 'not JSON',
    });

    const stringify = jest.spyOn(JSON, 'stringify');
    try {
      await expect(
        store.captureWorkOrder(context, workOrderSource({ sourcePayload })),
      ).rejects.toThrow('INVALID_WORK_SOURCE');
      expect(stringify).not.toHaveBeenCalledWith(sourcePayload);
    } finally {
      stringify.mockRestore();
    }

    expect(query).not.toHaveBeenCalled();
  });

  test('fails closed on inherited toJSON before storing Task payloads', async () => {
    const { store, query } = fixture();
    const toJSON = jest.fn(function (this: unknown) {
      return this;
    });
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
    Object.defineProperty(Object.prototype, 'toJSON', {
      configurable: true,
      value: toJSON,
    });
    const stringify = jest.spyOn(JSON, 'stringify');
    try {
      await expect(store.capture(context, '764', 2061, source(task))).rejects.toThrow(
        'INVALID_WORK_PAYLOAD',
      );
      expect(stringify).not.toHaveBeenCalled();
      expect(toJSON).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
      if (previous) Object.defineProperty(Object.prototype, 'toJSON', previous);
      else delete (Object.prototype as { toJSON?: unknown }).toJSON;
    }
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects negative zero in parsed Task objects before JSON serialization', async () => {
    const { store, query } = fixture();
    const input = source({ ...task, amount: -0 });
    const stringify = jest.spyOn(JSON, 'stringify');
    try {
      await expect(store.capture(context, '764', 2061, input)).rejects.toThrow(
        'INVALID_WORK_PAYLOAD',
      );
      expect(stringify).not.toHaveBeenCalled();
    } finally {
      stringify.mockRestore();
    }
    expect(query).not.toHaveBeenCalled();
  });

  test('rejects sparse arrays, enumerable array properties, and enumerable accessors', async () => {
    const { store, query } = fixture();
    const sparse = [] as unknown[];
    sparse[1] = 'value';
    const withExtraProperty: unknown[] & { extra?: string } = ['value'];
    withExtraProperty.extra = 'not JSON array content';
    const withAccessor: Record<string, unknown> = {};
    Object.defineProperty(withAccessor, 'value', {
      enumerable: true,
      get: () => 'not a data property',
    });
    const withCustomPrototype = Object.assign(Object.create({ inherited: true }), {
      value: 'not a plain object',
    }) as object;
    let proxyEnumerationStarted = false;
    const proxied = new Proxy(
      { value: 'not a JSON parser result' },
      {
        ownKeys: (target) => {
          proxyEnumerationStarted = true;
          return Reflect.ownKeys(target);
        },
      },
    );

    for (const nested of [sparse, withExtraProperty, withAccessor, withCustomPrototype, proxied]) {
      await expect(
        store.captureWorkOrder(context, workOrderSource({ sourcePayload: { nested } })),
      ).rejects.toThrow('INVALID_WORK_SOURCE');
    }

    expect(proxyEnumerationStarted).toBe(false);
    expect(query).not.toHaveBeenCalled();
  });

  test('reads one Work Order snapshot by full identity, Group and exact ID only', async () => {
    const { store, query, createScope } = fixture();
    await expect(store.getWorkOrder(context, '764', 1142)).resolves.toBeNull();

    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    const read = query.mock.calls.find(([sql]) =>
      sql.includes('FROM leaf_foundation.work_order_captures w'),
    );
    expect(read?.[0]).toContain('w.tenant_id=$1 AND w.river_user_id=$2 AND w.leaf_user_id=$3');
    expect(read?.[0]).toContain('w.group_id=$4 AND w.work_order_id=$5');
    expect(read?.[0]).toContain('octet_length(w.source_identity)<=$7');
    expect(read?.[0]).toContain('octet_length(w.source_tool)<=$8');
    expect(read?.[0]).toContain('octet_length(w.source_payload::text) <= $6');
    expect(read?.[1]).toEqual([
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      1142,
      1024 * 1024,
      256,
      128,
    ]);
  });

  test.each(['task-source-hash', 'subtask-hash'] as const)(
    'fails closed on a corrupted %s in search, detail, and conversation reads',
    async (tamper) => {
      const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
      const reads = [
        (store: LeafWorkStore) => store.search(context, { groupId: '764' }),
        (store: LeafWorkStore) => store.getTask(context, '764', 2061),
        (store: LeafWorkStore) => store.relatedForConversation(context, conversationId, ['764']),
      ];

      for (const read of reads) {
        const { store } = capturedReadFixture(tamper);
        await expect(read(store)).rejects.toThrow('STORED_WORK_PAYLOAD_HASH_MISMATCH');
      }
    },
  );

  test('marks verified source JSON while omitting transport-only serialized fields', async () => {
    const { store, query } = capturedReadFixture();
    const result = await store.search(context, { groupId: '764' });
    expect(result.tasks[0]).toMatchObject({
      task_id: 2061,
      payload_integrity: 'verified',
      subtasks: [{ subtask_id: 8, payload_integrity: 'verified' }],
    });
    expect(result.tasks[0]).not.toHaveProperty('task_payload_json');
    expect(result.tasks[0]).not.toHaveProperty('source_payload_json');
    expect(result.tasks[0]?.subtasks[0]).not.toHaveProperty('payload_json');
    const queryText = query.mock.calls.find(([sql]) =>
      sql.includes('SELECT c.capture_id,c.group_id,c.task_id,c.name,c.status'),
    )?.[0];
    expect(queryText).toContain('c.task_payload::text AS task_payload_json');
    expect(queryText).toContain('s.payload::text');
  });

  test('search is scoped to tenant, RiverChat account, LEAF identity, and Group', async () => {
    const { store, query, createScope } = fixture();
    const result = await store.search(context, { groupId: '764', query: '1142' });
    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    expect(result.page).toEqual({ unit: 'tasks', limit: 25, offset: 0, total: 0, hasMore: false });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3'),
      ['tenant-a', 'river-a', 'leaf-a', '764', null, '1142', null, null, 25, 0],
    );
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('SELECT COUNT(*)::text AS total FROM latest c'),
      ),
    ).toBe(true);
  });

  test('filters local Task candidates by source entry date with scoped pagination', async () => {
    const { store, query } = fixture();
    await store.search(context, {
      groupId: '764',
      fromDate: '2026-10-01',
      throughDate: '2026-10-15',
      limit: 10,
    });
    const calls = query.mock.calls.filter(
      ([sql]) => sql.includes('FROM latest c') && sql.includes('ai_tasks,entry_date'),
    );
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toContain('c.source_payload_hash IS NOT NULL');
    expect(calls[0]?.[1]).toEqual([
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      null,
      null,
      '2026-10-01',
      '2026-10-15',
    ]);
    expect(calls[1]?.[0]).toContain('LIMIT $9 OFFSET $10');
    expect(calls[1]?.[1]).toEqual([
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      null,
      null,
      '2026-10-01',
      '2026-10-15',
      10,
      0,
    ]);
  });

  test('rejects invalid local Task date filters before database access', async () => {
    const { store, query } = fixture();
    await expect(store.search(context, { groupId: '764', fromDate: '2026-02-30' })).rejects.toThrow(
      'INVALID_WORK_SEARCH',
    );
    await expect(
      store.search(context, {
        groupId: '764',
        fromDate: '2026-10-15',
        throughDate: '2026-10-01',
      }),
    ).rejects.toThrow('INVALID_WORK_SEARCH');
    expect(query).not.toHaveBeenCalled();
  });

  test('does not misreport a missing local Task count row as zero', async () => {
    const { store, query } = fixture();
    const originalQuery = query.getMockImplementation();
    if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT COUNT(*)::text AS total FROM latest c'))
        return { rows: [], rowCount: 0 };
      return originalQuery(sql, values);
    });
    await expect(store.search(context, { groupId: '764', query: 'A-4-2' })).rejects.toThrow(
      'INVALID_STORED_TASK',
    );
  });

  test('does not misreport a missing local Work Order count row as zero', async () => {
    const { store } = fixture();
    await expect(store.capturedWorkOrderInventory(context, '764')).rejects.toThrow(
      'INVALID_STORED_WORK_ORDER',
    );
  });

  test('counts only this account and Group’s captured Work Order IDs', async () => {
    const { store, query } = fixture();
    const originalQuery = query.getMockImplementation();
    if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('COUNT(DISTINCT work_order_id)::text AS captured'))
        return {
          rows: [{ captured: '2', last_source_read_at: new Date('2026-10-04T00:00:00Z') }],
          rowCount: 1,
        };
      return originalQuery(sql, values);
    });
    await expect(store.capturedWorkOrderInventory(context, '764')).resolves.toEqual({
      captured: 2,
      lastSourceReadAt: '2026-10-04T00:00:00.000Z',
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4'),
      ['tenant-a', 'river-a', 'leaf-a', '764'],
    );
  });

  test('counts only verified full Work Order source dates and rejects a changed hash', async () => {
    const payload = {
      item: {
        id_work_order: 1142,
        id_group: 764,
        entry_date: '2026-10-03 10:00:00',
        title: 'Inspect',
        content: 'Site visit',
        status: 'pending',
        priority: 'medium',
      },
    };
    const { store, query } = fixture();
    const original = query.getMockImplementation();
    if (!original) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    let sourceHash = canonicalHash(payload);
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (
        sql.includes('FROM leaf_foundation.work_order_captures') &&
        sql.includes('AS source_payload_bytes,source_payload_hash')
      )
        return {
          rows: [
            {
              work_order_id: '1142',
              source_payload_json: JSON.stringify(payload),
              source_payload_bytes: String(Buffer.byteLength(JSON.stringify(payload))),
              source_payload_hash: sourceHash,
            },
          ],
          rowCount: 1,
        };
      return original(sql, values);
    });
    await expect(
      store.capturedWorkOrderDateCounts(context, '764', '2026-10-01', '2026-10-15'),
    ).resolves.toEqual({ createdInWindow: 1, missingOrInvalidEntryDate: 0, unverified: 0 });
    sourceHash = 'tampered';
    await expect(
      store.capturedWorkOrderDateCounts(context, '764', '2026-10-01', '2026-10-15'),
    ).rejects.toThrow('STORED_WORK_PAYLOAD_HASH_MISMATCH');
  });

  test('counts captured Tasks through the existing all-Group PMS read scope', async () => {
    const { store, query, createScope } = fixture();
    await expect(store.capturedTaskCountsByGroup(context, ['764', '766'])).resolves.toEqual(
      new Map([
        ['764', 0],
        ['766', 0],
      ]),
    );
    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'all-group',
      groupIds: ['764', '766'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    const count = query.mock.calls.find(([sql]) => sql.includes('COUNT(*)::text AS total'));
    expect(count?.[0]).toContain('DISTINCT ON (group_id,task_id)');
    expect(count?.[0]).toContain('group_id=ANY($4::text[])');
    expect(count?.[1]).toEqual(['tenant-a', 'river-a', 'leaf-a', ['764', '766']]);
  });

  test('does not count Groups missing from the existing permission scope', async () => {
    const { store, query } = fixture();
    await expect(store.capturedTaskCountsByGroup(context, ['764', '765'])).rejects.toThrow(
      'WORK_SCOPE_CHANGED',
    );
    expect(query).not.toHaveBeenCalledWith(
      expect.stringContaining('COUNT(*)::text AS total'),
      expect.anything(),
    );
  });

  test('keeps scoped latest-capture selection without candidate or reference ceilings', async () => {
    const { store, query, createScope } = workOrderTaskReferenceFixture();
    await store.workOrderReferences(context, '764', 1142);

    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    const summaryCall = query.mock.calls.find(([statement]) =>
      statement.includes('candidate_capture_history AS MATERIALIZED'),
    );
    const sql = summaryCall?.[0];
    expect(summaryCall?.[1]).toEqual(['tenant-a', 'river-a', 'leaf-a', '764', 1142, 25, 0]);
    expect(sql).not.toMatch(/LIMIT \$\d+\+1/);
    expect(sql).toContain('c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3');
    expect(sql).toContain('c.group_id=$4 AND s.work_order_id=$5');
    expect(sql).toContain('SELECT DISTINCT task_id FROM candidate_capture_history');
    expect(sql).toContain('CROSS JOIN LATERAL');
    expect(sql).toContain('c.task_id=candidate_tasks.task_id');
    expect(sql).toContain('ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC');
    expect(sql).toContain('LIMIT 1');
    expect(sql).toContain('s.work_order_id=$5');
    expect(sql).toContain('c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC');
    expect(sql).toContain('SELECT (SELECT COUNT(*)::text FROM matching) AS total_count');
    expect(sql).toContain('page_cost AS');
    expect(sql).toContain('JOIN leaf_foundation.work_task_captures c ON c.capture_id=p.capture_id');
    expect(sql).toContain("source_subtask.value->>'id_work_order'=s.work_order_id::text");
    expect(sql).toContain("jsonb_typeof(source_subtask.value->'id_work_order')='number'");
    expect(sql).toContain('LIMIT $6 OFFSET $7');
    expect(sql).not.toContain('SELECT DISTINCT ON (task_id) *');

    const dataCall = query.mock.calls.find(
      ([statement]) =>
        statement.includes('candidate_capture_history AS MATERIALIZED') &&
        statement.includes('SELECT c.capture_id,c.group_id,c.task_id,c.name'),
    );
    expect(dataCall?.[0]).not.toMatch(/LIMIT \$\d+\+1/);
    expect(dataCall?.[1]).toEqual(['tenant-a', 'river-a', 'leaf-a', '764', 1142, 25, 0]);
  });

  test.each([
    ['missing', { item: { id_work_order: 1142, id_group: 764 } }],
    ['null', { item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: null } }],
    ['zero', { item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: 0 } }],
    ['mismatched', { item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: 9 } }],
  ])(
    'resolves Task references independently of the Work Order reverse Subtask ID (%s)',
    async (label, workOrderPayload) => {
      const { store, query } = workOrderTaskReferenceFixture({ workOrderPayload });
      await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
        page: { total: 1 },
        tasks: [{ task_id: 2061 }],
      });
      const sourceQuery = query.mock.calls.find(([sql]) =>
        sql.includes('candidate_capture_history AS MATERIALIZED'),
      );
      expect(sourceQuery).toBeDefined();
      expect(sourceQuery?.[1]).toEqual(['tenant-a', 'river-a', 'leaf-a', '764', 1142, 25, 0]);
      expect(sourceQuery?.[0]).toContain(
        "source_subtask.value->>'id_work_order'=s.work_order_id::text",
      );
    },
  );

  test('rejects an oversized Task-reference page estimate before fetching payloads', async () => {
    const { store, query } = workOrderTaskReferenceFixture();
    const originalQuery = query.getMockImplementation();
    if (!originalQuery) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT (SELECT COUNT(*)::text FROM matching) AS total_count'))
        return {
          rows: [
            {
              total_count: '1',
              candidate_count: '1',
              page_bytes: String(8 * 1024 * 1024 + 1),
              has_excess_subtasks: false,
            },
          ],
          rowCount: 1,
        };
      return originalQuery(sql, values);
    });

    await expect(store.workOrderReferences(context, '764', 1142)).rejects.toThrow(
      'STORED_WORK_REFERENCES_TOO_LARGE',
    );
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('SELECT c.capture_id,c.group_id,c.task_id,c.name'),
      ),
    ).toBe(false);
  });

  test('does not reject Work Order candidate history above the removed ceiling', async () => {
    const { store, query } = workOrderTaskReferenceFixture({ candidateHistoryCount: '10001' });
    await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
      page: { total: 1 },
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('SELECT c.capture_id,c.group_id,c.task_id')),
    ).toBe(true);
  });

  test('returns Task-unit pagination and verifies every Task/Subtask reference payload', async () => {
    const { store } = workOrderTaskReferenceFixture();
    await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
      page: { unit: 'tasks', limit: 25, offset: 0, total: 1, hasMore: false },
      tasks: [
        {
          task_id: 2061,
          subtasks: [
            {
              subtask_id: 8,
              payload_integrity: 'verified',
            },
          ],
        },
      ],
    });
  });

  test('reference subset validates stored count against the full source while returning only linked Subtasks', async () => {
    const secondSubtask = {
      ai_subtasks_id: 9,
      ai_tasks_id: 2061,
      id_work_order: 1142,
      action: 'Confirm repair',
    };
    const sourceWithTwoSubtasks = {
      ai_tasks: {
        ai_tasks_id: 2061,
        id_group: 764,
        name: 'Water leak',
        status: 'pending',
      },
      ai_subtasks: [{ ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 }, secondSubtask],
      assigned_admin: null,
    };
    const { store } = workOrderTaskReferenceFixture({
      taskSourcePayload: sourceWithTwoSubtasks,
      storedSubtaskCount: 2,
    });

    await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
      tasks: [{ subtask_count: 2, subtasks: [{ subtask_id: 8 }] }],
    });
  });

  test('reference subset rejects a stored Subtask count that differs from its full source payload', async () => {
    const sourceWithTwoSubtasks = {
      ai_tasks: {
        ai_tasks_id: 2061,
        id_group: 764,
        name: 'Water leak',
        status: 'pending',
      },
      ai_subtasks: [
        { ai_subtasks_id: 8, ai_tasks_id: 2061, id_work_order: 1142 },
        { ai_subtasks_id: 9, ai_tasks_id: 2061, id_work_order: 1142 },
      ],
      assigned_admin: null,
    };
    const { store } = workOrderTaskReferenceFixture({
      taskSourcePayload: sourceWithTwoSubtasks,
      storedSubtaskCount: 1,
    });

    await expect(store.workOrderReferences(context, '764', 1142)).rejects.toThrow(
      'INVALID_STORED_WORK_COUNT',
    );
  });

  test('parses Work Order linked JSONB text without losing round-trippable decimals', async () => {
    const { store, query } = workOrderTaskReferenceFixture({
      taskPayload: {
        ai_tasks_id: 2061,
        id_group: 764,
        name: 'Water leak',
        status: 'pending',
        amount: 0.1,
      },
      subtaskPayload: {
        ai_subtasks_id: 8,
        ai_tasks_id: 2061,
        id_work_order: 1142,
        ratio: 1.25,
      },
    });
    const result = await store.workOrderReferences(context, '764', 1142);

    expect(result.tasks[0]?.task_payload.amount).toBe(0.1);
    expect(result.tasks[0]?.subtasks[0]?.payload.ratio).toBe(1.25);
    const taskRead = query.mock.calls.find(([sql]) =>
      sql.includes('SELECT c.capture_id,c.group_id,c.task_id'),
    );
    const subtaskRead = query.mock.calls.find(([sql]) =>
      sql.includes('SELECT s.capture_id,s.subtask_id,s.work_order_id,s.source_order,'),
    );
    expect(taskRead?.[0]).toContain('c.task_payload::text AS task_payload_json');
    expect(taskRead?.[0]).toContain('c.source_payload::text AS source_payload_json');
    expect(subtaskRead?.[0]).toContain('s.payload::text AS payload_json');
  });

  test('marks hashless reference-only Task/Subtask payloads as legacy-unverified', async () => {
    const { store } = workOrderTaskReferenceFixture({
      taskSourcePayloadHash: null,
      subtaskPayloadHash: null,
    });
    await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
      tasks: [
        {
          subtasks: [{ payload_integrity: 'unverified_legacy' }],
        },
      ],
    });
  });

  test.each([
    ['Task source hash', { taskSourcePayloadHash: 'tampered-task-hash' }],
    ['Subtask hash', { subtaskPayloadHash: 'tampered-subtask-hash' }],
  ])('fails closed for a mismatched %s in reference-only results', async (_label, overrides) => {
    const { store } = workOrderTaskReferenceFixture(overrides);
    await expect(store.workOrderReferences(context, '764', 1142)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
  });

  test('omits a reference-only Subtask when its source embeds a different Task ID', async () => {
    const { store } = workOrderTaskReferenceFixture({
      subtaskPayload: { ai_subtasks_id: 8, ai_tasks_id: 9999, id_work_order: 1142 },
    });
    await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
      page: { total: 0 },
      tasks: [],
    });
  });

  test('retains pagination beyond the removed Task reference ceiling', async () => {
    const { store, query } = workOrderTaskReferenceFixture({ referenceTotal: '1001' });
    await expect(store.workOrderReferences(context, '764', 1142)).resolves.toMatchObject({
      page: { total: 1001, hasMore: true },
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('SELECT c.capture_id,c.group_id,c.task_id')),
    ).toBe(true);
  });

  test('verifies snapshot reference hashes and reports captured-only completeness', async () => {
    const { store } = workOrderSnapshotFixture();
    await expect(store.getWorkOrder(context, '764', 1142)).resolves.toMatchObject({
      reference_completeness: 'captured_only_unconfirmed',
      subtask_references_page: { unit: 'subtask_references', total: 1 },
      subtask_references: [{ task_id: 2061, payload_integrity: 'verified' }],
    });
  });

  test.each([
    ['missing', { item: { id_work_order: 1142, id_group: 764 } }],
    ['null', { item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: null } }],
    ['zero', { item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: 0 } }],
    ['mismatched', { item: { id_work_order: 1142, id_group: 764, ai_subtasks_id: 9 } }],
  ])(
    'returns Task references regardless of the Work Order reverse Subtask ID (%s)',
    async (_label, workOrderPayload) => {
      const { store, query } = workOrderSnapshotFixture({ workOrderPayload });
      await expect(store.getWorkOrder(context, '764', 1142)).resolves.toMatchObject({
        subtask_references_page: { total: 1 },
        subtask_references: [{ task_id: 2061, subtask_id: 8 }],
      });
      const summary = query.mock.calls.find(([sql]) => sql.includes('AS reference_total'));
      expect(summary?.[1]).toEqual([
        'tenant-a',
        'river-a',
        'leaf-a',
        '764',
        1142,
        'wo-capture-a',
        25,
        0,
      ]);
      expect(summary?.[0]).toContain(
        "source_subtask.value->>'id_work_order'=s.work_order_id::text",
      );
    },
  );

  test('reads scoped snapshot reference history without imposing a total ceiling', async () => {
    const { store, query } = workOrderSnapshotFixture();
    await store.getWorkOrder(context, '764', 1142);

    const summaryCall = query.mock.calls.find(([sql]) => sql.includes('AS reference_total'));
    expect(summaryCall).toBeDefined();
    const summarySql = summaryCall?.[0] ?? '';
    expect(summaryCall?.[1]).toEqual([
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      1142,
      'wo-capture-a',
      25,
      0,
    ]);
    expect(summarySql).not.toMatch(/LIMIT \$\d+\+1/);
    expect(summarySql).toContain('r.work_order_capture_id=$6 AND r.tenant_id=$1');
    expect(summarySql).toContain('r.river_user_id=$2 AND r.leaf_user_id=$3 AND r.group_id=$4');
    expect(summarySql).toContain('r.work_order_id=$5');
    expect(summarySql).toContain('c.tenant_id=$1');
    expect(summarySql).toContain('SELECT DISTINCT task_id FROM candidate_reference_history');
    expect(summarySql).toContain('CROSS JOIN LATERAL');
    expect(summarySql).toContain('c.task_id=candidate_tasks.task_id');
    expect(summarySql).toContain('c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC');
    expect(
      summarySql.indexOf('SELECT DISTINCT task_id FROM candidate_reference_history'),
    ).toBeLessThan(summarySql.indexOf('CROSS JOIN LATERAL'));

    const dataCall = query.mock.calls.find(
      ([sql]) =>
        sql.includes('candidate_reference_history AS MATERIALIZED') &&
        sql.includes('SELECT p.task_capture_id,p.task_id,p.task_source_read_at,'),
    );
    expect(dataCall?.[0]).not.toMatch(/LIMIT \$\d+\+1/);
    expect(dataCall?.[1]).toEqual([
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      1142,
      'wo-capture-a',
      25,
      0,
    ]);
  });

  test('marks hashless snapshot references unverified without manufacturing hashes', async () => {
    const { store } = workOrderSnapshotFixture({
      taskSourcePayloadHash: null,
      subtaskPayloadHash: null,
    });
    await expect(store.getWorkOrder(context, '764', 1142)).resolves.toMatchObject({
      subtask_references: [{ payload_integrity: 'unverified_legacy' }],
    });
  });

  test.each([
    ['Task source hash', { taskSourcePayloadHash: 'tampered-task-hash' }],
    ['Subtask hash', { subtaskPayloadHash: 'tampered-subtask-hash' }],
  ])('fails closed for a mismatched snapshot %s', async (_label, overrides) => {
    const { store } = workOrderSnapshotFixture(overrides);
    await expect(store.getWorkOrder(context, '764', 1142)).rejects.toThrow(
      'STORED_WORK_PAYLOAD_HASH_MISMATCH',
    );
  });

  test('fails closed when a snapshot Task payload identity disagrees with its link', async () => {
    const { store } = workOrderSnapshotFixture({
      taskPayload: {
        ai_tasks_id: 9999,
        id_group: 764,
        name: 'Water leak',
        status: 'pending',
      },
    });
    await expect(store.getWorkOrder(context, '764', 1142)).rejects.toThrow(
      'STORED_WORK_REFERENCE_IDENTITY_MISMATCH',
    );
  });

  test('rejects oversized snapshot page estimates before fetching reference payloads', async () => {
    const { store, query } = workOrderSnapshotFixture({ pageBytes: String(8 * 1024 * 1024) });
    await expect(store.getWorkOrder(context, '764', 1142)).rejects.toThrow(
      'STORED_WORK_REFERENCES_TOO_LARGE',
    );
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('SELECT p.task_capture_id,p.task_id,p.task_source_read_at,'),
      ),
    ).toBe(false);
  });

  test('retains pagination beyond the removed Subtask reference ceiling', async () => {
    const { store, query } = workOrderSnapshotFixture({ referenceTotal: '10001' });
    await expect(store.getWorkOrder(context, '764', 1142)).resolves.toMatchObject({
      subtask_references_page: { total: 10001, hasMore: true },
    });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('SELECT p.task_capture_id,p.task_id,p.task_source_read_at,'),
      ),
    ).toBe(true);
  });

  test('does not reject snapshot candidate history above the removed ceiling', async () => {
    const { store, query } = workOrderSnapshotFixture({ candidateHistoryCount: '10001' });
    await expect(store.getWorkOrder(context, '764', 1142)).resolves.toMatchObject({
      subtask_references_page: { total: 1 },
    });
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('SELECT p.task_capture_id,p.task_id,p.task_source_read_at,'),
      ),
    ).toBe(true);
  });

  test('rejects invalid Work Order pagination before authorization or database reads', async () => {
    const { store, query, createScope } = fixture();
    await expect(store.getWorkOrder(context, '764', 1142, { limit: 0, offset: 0 })).rejects.toThrow(
      'INVALID_WORK_SEARCH',
    );
    await expect(
      store.workOrderReferences(context, '764', 1142, { limit: 25, offset: -1 }),
    ).rejects.toThrow('INVALID_WORK_SEARCH');
    expect(createScope).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  test.each([
    ['JSON scalar', 'null', 4, 'INVALID_STORED_WORK_PAYLOAD'],
    [
      'precision-losing decimal JSONB text',
      '{"amount":0.10000000000000001}',
      Buffer.byteLength('{"amount":0.10000000000000001}', 'utf8'),
      'INVALID_STORED_WORK_PAYLOAD',
    ],
    ['oversized JSON', 'null', 1024 * 1024 + 1, 'STORED_WORK_PAYLOAD_TOO_LARGE'],
    ['payload hash mismatch', '{"ok":true}', 11, 'STORED_WORK_PAYLOAD_HASH_MISMATCH'],
  ])('fails closed when a stored Work Order has %s', async (_label, payload, bytes, errorCode) => {
    const { store, query } = fixture();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT i.leaf_user_id'))
        return {
          rows: [
            {
              leaf_user_id: 'leaf-a',
              expires_at: new Date('2027-01-01'),
              session_revoked_at: null,
              membership_revoked_at: null,
              status: 'ready',
              version: 'version-a',
              captured_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      if (sql.includes('FROM leaf_foundation.work_order_captures w'))
        return {
          rows: [
            {
              capture_id: 'wo-capture-a',
              group_id: '764',
              work_order_id: 1142,
              source_identity: 'source-a',
              source_tool: 'source-tool-a',
              source_payload_json: payload as string,
              source_payload_bytes: bytes,
              source_payload_hash: 'intentionally-untrusted-hash',
              source_read_at: new Date('2026-10-01T00:00:00Z'),
              captured_at: new Date('2026-10-01T00:00:01Z'),
              reference_total: '0',
              subtask_references: [],
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 1 };
    });
    await expect(store.getWorkOrder(context, '764', 1142)).rejects.toThrow(errorCode as string);
  });

  test.each([
    ['source identity', { sourceIdentity: 'i'.repeat(257) }],
    ['source tool', { sourceTool: 't'.repeat(129) }],
  ])('fails closed when stored Work Order %s exceeds its read bound', async (_label, overrides) => {
    const { store, query } = workOrderSnapshotFixture(overrides);
    await expect(store.getWorkOrder(context, '764', 1142)).rejects.toThrow(
      'INVALID_STORED_WORK_ORDER',
    );
    const read = query.mock.calls.find(([sql]) =>
      sql.includes('FROM leaf_foundation.work_order_captures w'),
    );
    expect(read?.[0]).toContain('THEN w.source_identity ELSE NULL END AS source_identity');
    expect(read?.[0]).toContain('THEN w.source_tool ELSE NULL END AS source_tool');
  });

  test('rejects unresolved Work Order ID zero instead of treating it as a reference', async () => {
    const { store, query } = fixture();
    await expect(store.workOrderReferences(context, '764', 0)).rejects.toThrow('INVALID_WORK_ID');
    expect(query).not.toHaveBeenCalled();
  });

  test('reads one exact latest capture and returns its full normalized Task and Subtasks', async () => {
    const { store, query } = fixture();
    const taskPayload = { ...task, id_house: 25 };
    const subtaskPayload = {
      ai_subtasks_id: 8,
      ai_tasks_id: 2061,
      id_work_order: 1142,
      action: 'Inspect the leak source',
    };
    const capturedAt = new Date('2026-09-30T03:00:00Z');
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT i.leaf_user_id'))
        return {
          rows: [
            {
              leaf_user_id: 'leaf-a',
              expires_at: new Date('2027-01-01'),
              session_revoked_at: null,
              membership_revoked_at: null,
              status: 'ready',
              version: 'version-a',
              captured_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      if (sql.includes('FROM leaf_foundation.work_task_captures c'))
        return {
          rows: [
            {
              capture_id: 'capture-latest',
              group_id: '764',
              task_id: '2061',
              name: taskPayload.name,
              status: taskPayload.status,
              house_id: '25',
              complaint_id: null,
              task_payload: taskPayload,
              source_payload: {
                ai_tasks: taskPayload,
                ai_subtasks: [subtaskPayload],
                assigned_admin: { id_user: 27 },
              },
              source_tool: 'get_ai_task_details',
              source_read_at: capturedAt,
              captured_at: capturedAt,
              completeness: 'bounded_exact_id',
              subtask_count: 1,
              subtasks_may_be_truncated: true,
              subtasks: [
                {
                  subtask_id: '8',
                  work_order_id: '1142',
                  source_order: 0,
                  payload: subtaskPayload,
                },
              ],
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 1 };
    });

    const result = await store.getTask(context, '764', 2061);
    expect(result).toMatchObject({
      capture_id: 'capture-latest',
      group_id: '764',
      task_id: 2061,
      task_payload: taskPayload,
      source_payload: {
        ai_tasks: taskPayload,
        ai_subtasks: [subtaskPayload],
        assigned_admin: { id_user: 27 },
      },
      source_tool: 'get_ai_task_details',
      completeness: 'bounded_exact_id',
      subtasks: [{ subtask_id: 8, work_order_id: 1142, source_order: 0, payload: subtaskPayload }],
    });
    const detailQuery = query.mock.calls.find(([sql]) =>
      sql.includes('FROM leaf_foundation.work_task_captures c'),
    );
    expect(detailQuery?.[0]).toContain(
      'WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3',
    );
    expect(detailQuery?.[0]).toContain(
      'ORDER BY c.source_read_at DESC,c.captured_at DESC,c.capture_id DESC',
    );
    expect(detailQuery?.[0]).toContain('LIMIT 1');
    expect(detailQuery?.[0]).toContain("jsonb_typeof(s.payload->'step_index')");
    expect(detailQuery?.[0]).toContain('s.source_order ASC NULLS LAST, s.subtask_id ASC');
    expect(detailQuery?.[0]).not.toMatch(/OFFSET|ILIKE|DISTINCT ON/i);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('LIMIT 1'), [
      'tenant-a',
      'river-a',
      'leaf-a',
      '764',
      2061,
    ]);
  });

  test('returns null when the authorized Group has no exact capture', async () => {
    const { store, query } = fixture();
    await expect(store.getTask(context, '764', 9999)).resolves.toBeNull();
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('WHERE c.tenant_id=$1 AND c.river_user_id=$2 AND c.leaf_user_id=$3'),
      ['tenant-a', 'river-a', 'leaf-a', '764', 9999],
    );
  });

  test('rejects precision-losing Task JSONB text in a Work Order snapshot', async () => {
    const { store, query } = workOrderSnapshotFixture({
      taskPayloadJson:
        '{"ai_tasks_id":2061,"id_group":764,"name":"Water leak","status":"pending","amount":0.10000000000000001}',
    });
    await expect(store.getWorkOrder(context, '764', 1142)).rejects.toThrow(
      'INVALID_STORED_WORK_PAYLOAD',
    );

    const read = query.mock.calls.find(([sql]) => sql.includes('SELECT p.task_capture_id'));
    expect(read?.[0]).toContain('t.task_payload::text AS task_payload_json');
    expect(read?.[0]).toContain('t.source_payload::text AS task_source_payload_json');
    expect(read?.[0]).toContain('s.payload::text AS subtask_payload_json');
  });

  test('rejects an unauthorized Group before querying its captured Task', async () => {
    const { store, query } = fixture();
    await expect(store.getTask(context, '765', 2061)).rejects.toThrow('WORK_SCOPE_CHANGED');
    expect(
      query.mock.calls.some(([sql]) => sql.includes('FROM leaf_foundation.work_task_captures c')),
    ).toBe(false);
  });

  test('persists an explicit conversation link only for an exact captured Task', async () => {
    const { store, query } = fixture();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT i.leaf_user_id'))
        return {
          rows: [
            {
              leaf_user_id: 'leaf-a',
              expires_at: new Date('2027-01-01'),
              session_revoked_at: null,
              membership_revoked_at: null,
              status: 'ready',
              version: 'version-a',
              captured_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      if (sql.includes('SELECT task_id FROM leaf_foundation.work_task_captures'))
        return { rows: [{ task_id: '2061' }], rowCount: 1 };
      return { rows: [], rowCount: 1 };
    });
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    await store.linkConversationTask(context, conversationId, '764', 2061);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO leaf_foundation.work_conversation_links'),
      ['tenant-a', 'river-a', 'leaf-a', conversationId, '764', 2061],
    );
  });

  test('fails closed when linking a Task without a captured source record', async () => {
    const { store, query } = fixture();
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    await expect(store.linkConversationTask(context, conversationId, '764', 2061)).rejects.toThrow(
      'WORK_CAPTURE_NOT_FOUND',
    );
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_conversation_links'),
      ),
    ).toBe(false);
  });

  test('reads related work through the account, conversation, and authorized Group keys', async () => {
    const { store, query } = fixture();
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    await store.relatedForConversation(context, conversationId, ['764']);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INNER JOIN leaf_foundation.work_conversation_links'),
      ['tenant-a', 'river-a', 'leaf-a', ['764'], conversationId],
    );
  });

  test('reads paginated chats linked to one exact Task within the authenticated identity and Group', async () => {
    const { store, query, createScope } = fixture();
    const linkedAt = new Date('2026-10-01T12:34:56.000Z');
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('WITH matching_conversations AS MATERIALIZED'))
        return {
          rows: [
            {
              total_count: '3',
              conversation_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
              linked_at: linkedAt,
            },
          ],
          rowCount: 1,
        };
      if (sql.includes('SELECT i.leaf_user_id'))
        return {
          rows: [
            {
              leaf_user_id: 'leaf-a',
              expires_at: new Date('2027-01-01'),
              session_revoked_at: null,
              membership_revoked_at: null,
              status: 'ready',
              version: 'version-a',
              captured_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 1 };
    });

    await expect(
      store.conversationsForTask(context, '764', 2061, { limit: 1, offset: 1 }),
    ).resolves.toEqual({
      page: { unit: 'conversations', limit: 1, offset: 1, total: 3, hasMore: true },
      conversations: [
        {
          conversation_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
          linked_at: linkedAt.toISOString(),
        },
      ],
    });

    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    const read = query.mock.calls.find(([sql]) =>
      sql.includes('WITH matching_conversations AS MATERIALIZED'),
    );
    expect(read?.[0]).toContain('l.tenant_id=$1 AND l.river_user_id=$2 AND l.leaf_user_id=$3');
    expect(read?.[0]).toContain('l.group_id=$4 AND l.task_id=$5');
    expect(read?.[0]).toContain('c.group_id=$4 AND c.task_id=$5');
    expect(read?.[1]).toEqual(['tenant-a', 'river-a', 'leaf-a', '764', 2061, 1, 1]);
  });

  test('rejects invalid Task identity and pagination before Group authorization or database access', async () => {
    const { store, query, createScope } = fixture();
    for (const [groupId, taskId, page] of [
      ['0764', 2061, { limit: 25, offset: 0 }],
      ['764', 0, { limit: 25, offset: 0 }],
      ['764', 2061, { limit: 0, offset: 0 }],
      ['764', 2061, { limit: 25, offset: -1 }],
    ] as const) {
      await expect(store.conversationsForTask(context, groupId, taskId, page)).rejects.toThrow(
        groupId === '0764' || taskId === 0 ? 'INVALID_WORK_ID' : 'INVALID_WORK_SEARCH',
      );
    }
    expect(createScope).not.toHaveBeenCalled();
    expect(query).not.toHaveBeenCalled();
  });

  test('returns an empty page when the exact Task has no existing chat links', async () => {
    const { store, query } = fixture();
    query.mockImplementation(async (sql: string) => {
      if (sql.includes('WITH matching_conversations AS MATERIALIZED'))
        return {
          rows: [{ total_count: '0', conversation_id: null, linked_at: null }],
          rowCount: 1,
        };
      if (sql.includes('SELECT i.leaf_user_id'))
        return {
          rows: [
            {
              leaf_user_id: 'leaf-a',
              expires_at: new Date('2027-01-01'),
              session_revoked_at: null,
              membership_revoked_at: null,
              status: 'ready',
              version: 'version-a',
              captured_at: new Date(),
            },
          ],
          rowCount: 1,
        };
      return { rows: [], rowCount: 1 };
    });

    await expect(store.conversationsForTask(context, '764', 2061)).resolves.toEqual({
      page: { unit: 'conversations', limit: 25, offset: 0, total: 0, hasMore: false },
      conversations: [],
    });
  });

  test('rejects reverse lookup for a Group outside the current LEAF read scope', async () => {
    const { store, query, createScope } = fixture();
    await expect(store.conversationsForTask(context, '765', 2061)).rejects.toThrow(
      'WORK_SCOPE_CHANGED',
    );
    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['765'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    expect(
      query.mock.calls.some(([sql]) => sql.includes('WITH matching_conversations AS MATERIALIZED')),
    ).toBe(false);
  });

  test('removes an explicit link without changing LEAF work records', async () => {
    const { store, query } = fixture();
    const conversationId = 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c';
    await store.unlinkConversationTask(context, conversationId, '764', 2061);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('DELETE FROM leaf_foundation.work_conversation_links'),
      ['tenant-a', 'river-a', 'leaf-a', conversationId, '764', 2061],
    );
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('DELETE FROM leaf_foundation.work_task_captures'),
      ),
    ).toBe(false);
  });

  test('capture failure history is scoped to tenant, account and Group', async () => {
    const { store, query } = fixture();
    await store.recentAttempts(context, '764');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3'),
      ['tenant-a', 'river-a', 'leaf-a', '764'],
    );
  });

  test('rejects a revoked session after initial authorization, before writing', async () => {
    const { store, query } = fixture();
    query.mockImplementation(async (sql: string) =>
      sql.includes('SELECT i.leaf_user_id')
        ? {
            rows: [
              {
                leaf_user_id: 'leaf-a',
                expires_at: new Date('2027-01-01'),
                session_revoked_at: new Date(),
                membership_revoked_at: null,
                status: 'ready',
                version: 'version-a',
                captured_at: new Date(),
              },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 1 },
    );
    await expect(store.capture(context, '764', 2061, source(task))).rejects.toThrow(
      'WORK_SCOPE_CHANGED',
    );
    expect(
      query.mock.calls.some(([sql]) =>
        sql.includes('INSERT INTO leaf_foundation.work_task_captures'),
      ),
    ).toBe(false);
  });

  test('rolls back the Task and Subtask if atomic success logging fails', async () => {
    const { store, query } = fixture();
    const original = query.getMockImplementation();
    if (!original) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    const subtask = { ai_subtasks_id: 5, ai_tasks_id: 2061, action: 'Inspect' };
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('INSERT INTO leaf_foundation.work_capture_attempts'))
        throw new Error('synthetic attempt insert failure');
      return original(sql, values);
    });
    await expect(store.capture(context, '764', 2061, source(task, [subtask]))).rejects.toThrow(
      'synthetic attempt insert failure',
    );
    const statements = (query.mock.calls as unknown as [string][]).map(([sql]) => sql);
    expect(
      statements.some((sql) => sql.includes('INSERT INTO leaf_foundation.work_subtask_captures')),
    ).toBe(true);
    expect(statements).toContain('ROLLBACK');
    expect(statements).not.toContain('COMMIT');
  });
});

describe('LeafWorkStore Group sync ledger', () => {
  test('creates one sync run inside the authenticated Group read scope', async () => {
    const { store, query, createScope } = fixture();
    const runId = await store.startGroupSyncRun(context, '764', {
      sourceTool: 'get_ai_tasks',
      sourceContract: 'group-page-v1',
    });

    expect(runId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(createScope).toHaveBeenCalledWith(context, {
      type: 'single',
      groupIds: ['764'],
      permission: { moduleCode: 'MODULE__PMS', capability: 'read' },
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO leaf_foundation.work_group_sync_runs'),
      [runId, 'tenant-a', 'river-a', 'leaf-a', '764', 'get_ai_tasks', 'group-page-v1'],
    );
  });

  test('rejects impossible source totals before touching the database', async () => {
    const { store, query } = fixture();
    await expect(
      store.checkpointGroupSyncRun(context, '764', 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c', {
        phase: 'capturing_tasks',
        taskOffset: 1,
        taskTotal: 0,
        taskCaptured: 1,
        taskFailed: 0,
        taskHasMore: false,
        workOrderOffset: 0,
        workOrderTotal: null,
        workOrderCaptured: 0,
        workOrderFailed: 0,
        workOrderHasMore: null,
        lastErrorCode: null,
      }),
    ).rejects.toThrow('INVALID_WORK_SYNC_CHECKPOINT');
    expect(query).not.toHaveBeenCalled();
  });

  test('marks only the caller-scoped active sync run failed after access loss', async () => {
    const { store, query } = fixture();
    await store.abortGroupSyncRunAfterAuthorizationLoss(
      context,
      '764',
      'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
    );
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("SET status='failed',last_error_code='AUTHORIZATION_CHANGED'"),
      [
        context.tenantId,
        context.riverUserId,
        context.leafUserId,
        '764',
        'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
      ],
    );
    expect(query.mock.calls[0][0]).toContain("AND status='running'");
  });

  test('returns only this account and Group sync history with explicit pagination', async () => {
    const { store, query } = fixture();
    const original = query.getMockImplementation();
    if (!original) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('COUNT(*)::text AS total FROM leaf_foundation.work_group_sync_runs'))
        return { rows: [{ total: '3' }], rowCount: 1 };
      if (sql.includes('SELECT * FROM leaf_foundation.work_group_sync_runs'))
        return {
          rows: [
            {
              run_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
              group_id: '764',
              source_tool: 'get_ai_tasks',
              source_contract: 'group-page-v1',
              status: 'partial',
              phase: 'capturing_tasks',
              task_offset: '2',
              task_total: '10',
              task_captured: '2',
              task_failed: '0',
              task_has_more: true,
              work_order_offset: '0',
              work_order_total: null,
              work_order_captured: '0',
              work_order_failed: '0',
              work_order_has_more: null,
              last_error_code: null,
              started_at: new Date('2026-10-01T00:00:00Z'),
              updated_at: new Date('2026-10-01T00:01:00Z'),
              finished_at: new Date('2026-10-01T00:01:00Z'),
            },
          ],
          rowCount: 1,
        };
      return original(sql, values);
    });

    await expect(
      store.groupSyncRunHistory(context, '764', { limit: 1, offset: 1 }),
    ).resolves.toMatchObject({
      page: { limit: 1, offset: 1, total: 3, hasMore: true },
      runs: [{ groupId: '764', sourceContract: 'group-page-v1', status: 'partial' }],
    });
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining(
        'tenant_id=$1 AND river_user_id=$2 AND leaf_user_id=$3 AND group_id=$4',
      ),
      ['tenant-a', 'river-a', 'leaf-a', '764'],
    );
  });

  test('cannot mark a run complete before both Task and Work Order sources are complete', async () => {
    const { store, query } = fixture();
    const original = query.getMockImplementation();
    if (!original) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT * FROM leaf_foundation.work_group_sync_runs'))
        return {
          rows: [
            {
              run_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
              group_id: '764',
              source_tool: 'get_ai_tasks',
              source_contract: 'group-page-v1',
              status: 'running',
              phase: 'capturing_tasks',
              task_offset: '10',
              task_total: '10',
              task_captured: '10',
              task_failed: '0',
              task_has_more: false,
              work_order_offset: '0',
              work_order_total: null,
              work_order_captured: '0',
              work_order_failed: '0',
              work_order_has_more: null,
              last_error_code: null,
              started_at: new Date('2026-10-01T00:00:00Z'),
              updated_at: new Date('2026-10-01T00:01:00Z'),
              finished_at: null,
            },
          ],
          rowCount: 1,
        };
      return original(sql, values);
    });

    await expect(
      store.finishGroupSyncRun(context, '764', 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c'),
    ).resolves.toBe('partial');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('SET status=$6,finished_at=clock_timestamp()'),
      ['tenant-a', 'river-a', 'leaf-a', '764', 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c', 'partial'],
    );
  });

  test('marks a verified empty Task and Work Order source as completed', async () => {
    const { store, query } = fixture();
    const original = query.getMockImplementation();
    if (!original) throw new Error('TEST_FIXTURE_QUERY_UNAVAILABLE');
    query.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('SELECT * FROM leaf_foundation.work_group_sync_runs'))
        return {
          rows: [
            {
              run_id: 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c',
              group_id: '764',
              source_tool: 'list_tasks',
              source_contract: 'leaf-task-registry-v1',
              status: 'running',
              phase: 'discovering_work_orders',
              task_offset: '0',
              task_total: '0',
              task_captured: '0',
              task_failed: '0',
              task_has_more: false,
              work_order_offset: '0',
              work_order_total: '0',
              work_order_captured: '0',
              work_order_failed: '0',
              work_order_has_more: false,
              last_error_code: null,
              started_at: new Date('2026-10-03T00:00:00Z'),
              updated_at: new Date('2026-10-03T00:01:00Z'),
              finished_at: null,
            },
          ],
          rowCount: 1,
        };
      return original(sql, values);
    });

    await expect(
      store.finishGroupSyncRun(context, '764', 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c'),
    ).resolves.toBe('completed');
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining('SET status=$6,finished_at=clock_timestamp()'),
      ['tenant-a', 'river-a', 'leaf-a', '764', 'b8c65b44-0a80-4a6b-9a60-2f31c4751b0c', 'completed'],
    );
  });
});
