import type { AuthContext, SqlValue } from './types';
import { LeafFoundation, payloadHash } from './service';
import { accessFixture } from './fixtures';

const actor: AuthContext = {
  tenantId: 'tenant',
  riverUserId: 'user',
  leafUserId: '1',
  sessionId: 'session',
};

function fixture(active = true, member = true) {
  const now = new Date('2026-11-10T00:00:00Z');
  const payload = accessFixture(actor.leafUserId, '1');
  const statements: string[] = [];
  const query = jest.fn(async (sql: string, _values?: SqlValue[]) => {
    statements.push(sql);
    if (sql.includes('SELECT i.leaf_user_id'))
      return { rows: active ? [{ leaf_user_id: actor.leafUserId }] : [], rowCount: null };
    if (sql.includes('FROM leaf_foundation.memberships'))
      return {
        rows: member
          ? [
              {
                group_id: '1',
                name: 'One',
                roles: [],
                membership_revoked_at: null,
                payload,
                payload_hash: payloadHash(payload),
                version: '1',
                captured_at: now,
                status: 'ready',
                last_error: null,
              },
            ]
          : [],
        rowCount: null,
      };
    return { rows: [], rowCount: null };
  });
  const connection = { query, release: jest.fn() };
  const service = new LeafFoundation({
    pool: { connect: async () => connection } as never,
    accessClient: { getUserAccess: jest.fn() },
    now: () => now,
  });
  return { service, statements, connection };
}

test('holds the authenticated session row through the room write transaction', async () => {
  const { service, statements } = fixture();
  await service.selectRoom(actor, { type: 'single', groupIds: ['1'] });
  const lock = statements.findIndex((sql) => sql.includes('FOR SHARE OF s'));
  const write = statements.findIndex((sql) => sql.includes('INSERT INTO leaf_foundation.rooms'));
  expect(statements[0]).toBe('BEGIN');
  expect(lock).toBeGreaterThan(0);
  expect(write).toBeGreaterThan(lock);
  expect(statements[statements.length - 1]).toBe('COMMIT');
});

test('a revoked session or missing membership cannot write a room', async () => {
  for (const [active, member, code] of [
    [false, true, 'SESSION_INVALID'],
    [true, false, 'ROOM_REVOKED'],
  ] as const) {
    const { service, statements } = fixture(active, member);
    await expect(service.selectRoom(actor, { type: 'single', groupIds: ['1'] })).rejects.toThrow(
      code,
    );
    expect(statements.some((sql) => sql.includes('INSERT INTO leaf_foundation.rooms'))).toBe(false);
  }
});
