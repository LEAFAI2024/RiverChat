import type { AuthContext, RoomRequest, SqlValue } from './types';
import { LeafFoundation, hash, payloadHash } from './service';
import { accessFixture } from './fixtures';

const context: AuthContext = {
  tenantId: 'tenant-1',
  riverUserId: 'river-1',
  leafUserId: 'leaf-1',
  sessionId: 'session-1',
};

function setup(state = 'ready', sessionState = 'active', hasRoom = true) {
  const statements: string[] = [];
  const now = new Date('2026-10-08T00:00:00Z');
  const payload = accessFixture(context.leafUserId, '1');
  const getUserAccess = jest.fn();
  const definition: RoomRequest = { type: 'single', groupIds: ['1'] };
  const connection = {
    query: jest.fn(async (statement: string, values?: SqlValue[]) => {
      statements.push(statement);
      if (statement.includes('pg_advisory_xact_lock')) throw new Error('READ_WAITED_ON_REFRESH');
      if (statement.includes('SELECT i.leaf_user_id')) {
        expect(statement).toContain('s.revoked_at IS NULL');
        expect(statement).toContain('s.expires_at>$5');
        expect(values).toEqual([
          context.tenantId,
          context.riverUserId,
          context.leafUserId,
          hash(context.sessionId),
          now,
        ]);
        return { rows: sessionState === 'active' ? [{ leaf_user_id: context.leafUserId }] : [] };
      }
      if (statement.includes('FROM leaf_foundation.memberships')) {
        expect(values).toEqual([context.tenantId, context.riverUserId]);
        let ageHours = 0;
        if (state === 'stale') ageHours = 73;
        if (state === 'cached') ageHours = 25;
        let status = 'ready';
        if (state === 'invalid') status = 'invalid';
        if (state === 'sync') status = 'pending';
        return {
          rows:
            state === 'missing'
              ? []
              : [
                  {
                    group_id: '1',
                    name: 'One',
                    roles: ['ROLE_COMMUNITY_MANAGER'],
                    membership_revoked_at: state === 'revoked' ? now : null,
                    payload,
                    payload_hash: payloadHash(payload),
                    version: 'synthetic-version',
                    captured_at: new Date(now.getTime() - ageHours * 3600000),
                    status,
                    last_error: null,
                  },
                ],
        };
      }
      if (statement.includes('FROM leaf_foundation.rooms')) {
        expect(values).toEqual([context.tenantId, context.riverUserId]);
        return { rows: hasRoom ? [{ definition, updated_at: now }] : [] };
      }
      return { rows: [] };
    }),
    release: jest.fn(),
  };
  const pool = { connect: jest.fn(async () => connection) };
  const foundation = new LeafFoundation({
    pool: pool as never,
    accessClient: { getUserAccess },
    now: () => now,
  });
  return { foundation, pool, connection, statements, getUserAccess };
}

describe('history Group snapshot reads', () => {
  it('uses a consistent read-only transaction without waiting on the refresh advisory lock', async () => {
    const { foundation, statements, connection } = setup('missing');

    await expect(foundation.listGroupsForHistory(context)).resolves.toEqual([]);

    expect(statements).toContain('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(statements.some((statement) => statement.includes('pg_advisory_xact_lock'))).toBe(false);
    expect(statements).toContain('COMMIT');
    expect(connection.release).toHaveBeenCalledTimes(1);
  });

  it.each(['tenantId', 'riverUserId', 'leafUserId', 'sessionId'] as const)(
    'validates missing %s before acquiring a connection',
    async (field) => {
      const { foundation, pool } = setup();
      await expect(foundation.listGroupsForHistory({ ...context, [field]: '' })).rejects.toThrow(
        'INVALID_ID',
      );
      expect(pool.connect).not.toHaveBeenCalled();
    },
  );
});

describe('workspace context committed snapshot read', () => {
  it.each([
    ['ready', 'READY'],
    ['cached', 'READY'],
    ['stale', 'STALE'],
    ['revoked', 'REVOKED'],
    ['missing', 'REVOKED'],
    ['invalid', 'SYNC_REQUIRED'],
    ['sync', 'SYNC_REQUIRED'],
  ])(
    'preserves %s room state as %s without locks, writes or remote access',
    async (state, expected) => {
      const { foundation, pool, connection, statements, getUserAccess } = setup(state);
      const result = await foundation.readWorkspaceContext(context);
      expect(result.room?.state).toBe(expected);
      expect(result.groups.length).toBe(['revoked', 'missing'].includes(state) ? 0 : 1);
      expect(pool.connect).toHaveBeenCalledTimes(1);
      expect(statements[0]).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      expect(
        statements.filter((sql) => sql.includes('FROM leaf_foundation.memberships')),
      ).toHaveLength(1);
      expect(statements.filter((sql) => sql.includes('SELECT i.leaf_user_id'))).toHaveLength(1);
      expect(statements.some((sql) => /pg_advisory|INSERT|UPDATE|DELETE/.test(sql))).toBe(false);
      expect(statements[statements.length - 1]).toBe('COMMIT');
      expect(getUserAccess).not.toHaveBeenCalled();
      expect(connection.release).toHaveBeenCalledTimes(1);
    },
  );

  it('retains groups without inventing a room when no room was saved', async () => {
    const { foundation } = setup('ready', 'active', false);
    const result = await foundation.readWorkspaceContext(context);
    expect(result.groups[0].snapshot?.version).toBe('synthetic-version');
    expect(result.room).toBeNull();
  });

  it.each(['expired', 'revoked', 'missing'])(
    'rejects %s sessions before reading groups or room',
    async (state) => {
      const { foundation, statements, connection, getUserAccess } = setup('ready', state);
      await expect(foundation.readWorkspaceContext(context)).rejects.toThrow('SESSION_INVALID');
      expect(statements.some((sql) => /FROM leaf_foundation.(memberships|rooms)/.test(sql))).toBe(
        false,
      );
      expect(statements[statements.length - 1]).toBe('ROLLBACK');
      expect(getUserAccess).not.toHaveBeenCalled();
      expect(connection.release).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['tenantId', 'riverUserId', 'leafUserId', 'sessionId'] as const)(
    'validates missing %s before acquiring a connection',
    async (field) => {
      const { foundation, pool } = setup();
      await expect(foundation.readWorkspaceContext({ ...context, [field]: '' })).rejects.toThrow(
        'INVALID_ID',
      );
      expect(pool.connect).not.toHaveBeenCalled();
    },
  );
});
