import type { RcConnection, RcPool } from './rcAccounts';
import { createRcAssignmentWriter } from './rcAssignmentWrite';

const intent = {
  tenantId: 'tenant',
  requestId: 'request',
  operation: 'assign' as const,
  accountId: 'RC-003',
  projectId: 'site',
  actorId: 'admin',
  fromUserId: 'A',
  toUserId: 'B',
  toLeafUserId: 'leaf-B',
  expectedVersion: 2,
  reason: 'handover',
};

function fixture() {
  const query = jest.fn(
    async (
      sql: string,
      _values?: readonly (string | number | null)[],
    ): Promise<{ rows: object[] }> => {
      if (sql.includes('FROM leaf_foundation.projects')) return { rows: [{ group_id: 'site' }] };
      if (sql.includes('FROM leaf_foundation.identities'))
        return { rows: [{ leaf_user_id: 'leaf-B' }] };
      if (sql.includes('UPDATE leaf_foundation.rc_accounts')) return { rows: [{ version: 3 }] };
      return { rows: [] };
    },
  );
  const release = jest.fn();
  const pool: RcPool = { connect: async () => ({ query, release }) as RcConnection };
  return { writer: createRcAssignmentWriter(pool), query, release };
}

it('updates only the expected tenant, project, holder and version and commits its receipt', async () => {
  const f = fixture();
  expect(await f.writer.write(intent)).toEqual({ ok: true, replayed: false, resultingVersion: 3 });
  const update = f.query.mock.calls.find(([sql]) =>
    sql.includes('UPDATE leaf_foundation.rc_accounts'),
  );
  expect(update?.[0]).toContain('holder_id IS NOT DISTINCT FROM $6');
  expect(update?.[1]).toEqual(['B', 'tenant', 'RC-003', 'site', 2, 'A']);
  const sql = f.query.mock.calls.map(([statement]) => statement);
  expect(sql.indexOf('COMMIT')).toBeGreaterThan(
    sql.findIndex((s) => s.includes('INSERT INTO leaf_foundation.rc_assignment_events')),
  );
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('creates an explicitly unassigned account only in a known tenant project', async () => {
  const f = fixture();
  const previous = f.query.getMockImplementation();
  f.query.mockImplementation(async (sql) => {
    if (sql.includes('INSERT INTO leaf_foundation.rc_accounts')) return { rows: [{ version: 0 }] };
    return previous!(sql);
  });
  const create = {
    ...intent,
    operation: 'create' as const,
    fromUserId: null,
    toUserId: null,
    toLeafUserId: null,
    expectedVersion: null,
  };
  expect(await f.writer.write(create)).toEqual({ ok: true, replayed: false, resultingVersion: 0 });
  expect(f.query.mock.calls.some(([sql]) => sql.includes('FROM leaf_foundation.identities'))).toBe(
    false,
  );
  const insert = f.query.mock.calls.find(([sql]) =>
    sql.includes('INSERT INTO leaf_foundation.rc_accounts'),
  );
  expect(insert?.[1]).toEqual(['tenant', 'RC-003', 'site', null]);
});

it('rejects an unknown project or stale recipient identity before writing', async () => {
  for (const missing of ['projects', 'identities']) {
    const f = fixture();
    const previous = f.query.getMockImplementation();
    f.query.mockImplementation(async (sql) => {
      if (sql.includes(`FROM leaf_foundation.${missing}`)) return { rows: [] };
      return previous!(sql);
    });
    expect(await f.writer.write(intent)).toEqual({
      ok: false,
      error: missing === 'projects' ? 'PROJECT_UNAVAILABLE' : 'RECIPIENT_UNAVAILABLE',
    });
    expect(
      f.query.mock.calls.some(([sql]) => sql.includes('UPDATE leaf_foundation.rc_accounts')),
    ).toBe(false);
  }
});

it('rejects stale assignment and does not insert an audit event', async () => {
  const f = fixture();
  f.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM leaf_foundation.projects')) return { rows: [{ group_id: 'site' }] };
    if (sql.includes('FROM leaf_foundation.identities'))
      return { rows: [{ leaf_user_id: 'leaf-B' }] };
    return { rows: [] };
  });
  expect(await f.writer.write(intent)).toEqual({ ok: false, error: 'STALE_ASSIGNMENT' });
  expect(
    f.query.mock.calls.some(([sql]) =>
      sql.includes('INSERT INTO leaf_foundation.rc_assignment_events'),
    ),
  ).toBe(false);
  expect(f.query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
});

it('rolls back and propagates an audit failure', async () => {
  const f = fixture();
  const failure = new Error('audit unavailable');
  const previous = f.query.getMockImplementation();
  f.query.mockImplementation(async (sql) => {
    if (sql.includes('INSERT INTO leaf_foundation.rc_assignment_events')) throw failure;
    return previous!(sql);
  });
  await expect(f.writer.write(intent)).rejects.toBe(failure);
  expect(f.query.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
  expect(f.release).toHaveBeenCalledTimes(1);
});

it('rejects an invalid expected version before connecting', async () => {
  const f = fixture();
  await expect(f.writer.write({ ...intent, expectedVersion: -1 })).rejects.toThrow(
    'INVALID_RC_WRITE',
  );
  expect(f.query).not.toHaveBeenCalled();
});

it('returns a historical receipt on replay, never an assertion of the current holder', async () => {
  const f = fixture();
  f.query.mockImplementation(async (sql) => {
    if (sql.includes('FROM leaf_foundation.rc_assignment_events'))
      return {
        rows: [
          {
            operation: 'assign',
            account_id: 'RC-003',
            project_id: 'site',
            actor_id: 'admin',
            from_user_id: 'A',
            to_user_id: 'B',
            expected_version: 2,
            resulting_version: 3,
            reason: 'handover',
          },
        ],
      };
    return { rows: [] };
  });
  expect(await f.writer.write(intent)).toEqual({ ok: true, replayed: true, resultingVersion: 3 });
  expect(
    f.query.mock.calls.some(([sql]) => sql.includes('UPDATE leaf_foundation.rc_accounts')),
  ).toBe(false);
  expect(await f.writer.write({ ...intent, toUserId: 'C' })).toEqual({
    ok: false,
    error: 'REQUEST_CONFLICT',
  });
});
