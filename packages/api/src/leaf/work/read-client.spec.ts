import { createHmac } from 'node:crypto';
import { LeafTaskReadClient } from './read-client';

const endpoint = 'https://tasks.leaf.test/work-read/mcp';
const secret = 'unit-test-only-secret-at-least-32-bytes';
const context = {
  tenantId: 'tenant-a',
  riverUserId: 'river-user-a',
  leafUserId: '27',
  sessionId: 'session-a',
};
const scope = { groupId: '764', snapshotVersion: 'snapshot-v3' };

function responseFor(request: RequestInit | undefined, payload: unknown): Response {
  const requestBody = JSON.parse(String(request?.body)) as { id: string };
  return new Response(
    JSON.stringify({
      jsonrpc: '2.0',
      id: requestBody.id,
      result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

function page(items: Record<string, unknown>[], overrides: Record<string, unknown> = {}) {
  return { items, total: items.length, limit: 50, offset: 0, has_more: false, ...overrides };
}

describe('LeafTaskReadClient', () => {
  test('sends a signed, single-Group read assertion and stable paginated Task query', async () => {
    const fetchImpl = jest.fn(async (_input, init) =>
      responseFor(init, page([{ ai_tasks_id: 2061, id_group: 764, name: 'Leak report' }])),
    );
    const client = new LeafTaskReadClient(endpoint, secret, fetchImpl, () => 1_800_000_000);

    const result = await client.listTasks(context, scope, {
      groupId: '764',
      statuses: ['pending'],
      dateField: 'end_date',
      dateFrom: '2026-10-03T00:00:00.000Z',
      dateTo: '2026-11-02T00:00:00.000Z',
      offset: 0,
    });

    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
    const [, init] = fetchImpl.mock.calls[0] as [string | URL | Request, RequestInit];
    const body = JSON.parse(String(init.body)) as { params: { name: string; arguments: object } };
    expect(body.params).toEqual({
      name: 'list_tasks',
      arguments: {
        id_group: 764,
        statuses: ['pending'],
        date_field: 'end_date',
        date_from: '2026-10-03T00:00:00.000Z',
        date_to: '2026-11-02T00:00:00.000Z',
        sort_by: 'ai_tasks_id',
        sort_dir: 'asc',
        limit: 50,
        offset: 0,
      },
    });
    const header = new Headers(init.headers).get('X-LEAF-Work-Context');
    expect(header).not.toBeNull();
    const [encoded, signature] = String(header).split('.');
    expect(signature).toBe(createHmac('sha256', secret).update(encoded).digest('base64url'));
    expect(JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))).toMatchObject({
      iss: 'librechat',
      aud: 'leaf-work-read',
      tenant_id: 'tenant-a',
      river_user_id: 'river-user-a',
      leaf_user_id: '27',
      group_id: '764',
      permission: 'MODULE__PMS:read',
      snapshot_version: 'snapshot-v3',
      iat: 1_800_000_000,
      exp: 1_800_000_045,
    });
  });

  test('rejects Task rows from a different Group', async () => {
    const fetchImpl = jest.fn(async (_input, init) =>
      responseFor(init, page([{ ai_tasks_id: 2061, id_group: 765, name: 'Wrong Group' }])),
    );
    const client = new LeafTaskReadClient(endpoint, secret, fetchImpl);
    await expect(client.listTasks(context, scope, { groupId: '764', offset: 0 })).rejects.toThrow(
      'WORK_READ_SCOPE_MISMATCH',
    );
  });

  test('rejects Subtasks with the wrong parent Task or Group', async () => {
    const fetchImpl = jest.fn(async (_input, init) =>
      responseFor(init, page([{ ai_subtasks_id: 9, ai_tasks_id: 2062, id_group: 764 }])),
    );
    const client = new LeafTaskReadClient(endpoint, secret, fetchImpl);
    await expect(
      client.listSubtasks(context, scope, { groupId: '764', taskId: 2061, offset: 0 }),
    ).rejects.toThrow('WORK_READ_SCOPE_MISMATCH');
  });

  test('rejects changing totals or contradictory has_more values', async () => {
    const fetchImpl = jest.fn(async (_input, init) =>
      responseFor(init, page([], { total: 1, has_more: false })),
    );
    const client = new LeafTaskReadClient(endpoint, secret, fetchImpl);
    await expect(client.listTasks(context, scope, { groupId: '764', offset: 0 })).rejects.toThrow(
      'INVALID_WORK_READ_PAGE',
    );
  });

  test.each([
    'http://tasks.example/work-read/mcp',
    'https://tasks.example/other',
    'https://user:password@tasks.example/work-read/mcp',
  ])('rejects an unapproved source endpoint %s', (invalidEndpoint) => {
    expect(() => new LeafTaskReadClient(invalidEndpoint, secret)).toThrow(
      'INVALID_WORK_READ_ENDPOINT',
    );
  });

  test('requires a signing secret', () => {
    expect(() => new LeafTaskReadClient(endpoint, '')).toThrow('INVALID_WORK_READ_ENDPOINT');
    expect(() => new LeafTaskReadClient(endpoint, 'short')).toThrow('INVALID_WORK_READ_ENDPOINT');
  });
});
