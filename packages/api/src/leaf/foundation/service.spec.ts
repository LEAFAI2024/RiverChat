import type { AuthContext, SqlConnection, SqlPool, SqlValue, VerifiedIdentity } from './types';
import type { AccessClient } from './client';
import { LeafFoundation } from './service';

describe('LeafFoundation project synchronization', () => {
  test('binds observed Projects with exactly the values used by the INSERT query', async () => {
    const context: AuthContext = {
      tenantId: 'tenant-a',
      riverUserId: 'river-user-a',
      leafUserId: 'leaf-user-a',
      sessionId: 'session-a',
    };
    const identity: VerifiedIdentity = {
      leafUserId: context.leafUserId,
      email: 'teow@example.test',
      name: 'Teow',
      memberships: [
        { groupId: 'project-a', name: 'Project A', roles: ['ROLE_MANAGER'] },
      ],
    };
    const now = new Date('2026-10-24T00:00:00.000Z');
    const calls: Array<{ sql: string; values?: SqlValue[] }> = [];
    const connection: SqlConnection = {
      async query<Row extends object = object>(sql: string, values?: SqlValue[]) {
        calls.push({ sql, values });
        const rows = sql.includes('INSERT INTO leaf_foundation.identities AS current_identity')
          ? [{ leaf_user_id: context.leafUserId }]
          : [];
        return { rows: rows as Row[], rowCount: rows.length };
      },
      release: jest.fn(),
    };
    const pool: SqlPool = { connect: async () => connection };
    const foundation = new LeafFoundation({
      pool,
      accessClient: { getUserAccess: jest.fn() } as AccessClient,
      now: () => now,
    });

    await foundation.bindSession(context, identity, new Date('2026-10-25T00:00:00.000Z'));

    const projectInsert = calls.find(({ sql }) => sql.includes('INSERT INTO leaf_foundation.projects'));
    expect(projectInsert?.values).toEqual([
      context.tenantId,
      ['project-a'],
      ['Project A'],
      now,
    ]);
  });
});
